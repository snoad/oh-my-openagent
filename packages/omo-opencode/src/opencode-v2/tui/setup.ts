import { omoRpcContract } from "../rpc/contract"
import { buildUnsupportedHostNotice, OPENCODE_V2_NOTICE_DURATION_MS } from "../startup-notice"
import { parseHostVersion } from "../version-guard"
import { registerTuiModules, tuiModules, type TuiModuleRegistration } from "./module-list"
import { tuiSetupModuleMarker } from "./module-marker"
import { logTuiSetup } from "./setup-log"
import { createToastDelivery, realTuiPollScheduler, type ToastDelivery, type TuiPollScheduler } from "./toast-poller"
import type { OmoToastPushEvent, OmoTuiRpcClient, TuiSetupContext } from "./tui-context-types"

// The lazy V2 TUI setup (plan task 37). This module evaluates only when an
// OpenCode 2 TUI host calls the entry's setup; a V1 TUI host that loads
// dist/tui.js never reaches it because the entry holds the only reference
// behind a dynamic import. The flip below is that module-level side effect.
tuiSetupModuleMarker.evaluated = true

export type TuiSetupDeps = {
  readonly scheduler?: TuiPollScheduler
  readonly modules?: readonly (TuiModuleRegistration | undefined)[]
  readonly notify?: (line: string) => void
}

function missingTuiMember(context: TuiSetupContext): string | undefined {
  const toast = context.ui?.toast
  if (toast === undefined || toast === null) return "ui.toast"
  if (typeof toast.show !== "function") return "ui.toast.show"
  return undefined
}

// The version-floor decision of the former tui-entry.ts, moved here (not
// duplicated): supported or unreported hosts get no toast at all.
function showFloorToast(context: TuiSetupContext): void {
  const version = context.app?.version
  if (typeof version !== "string" || version.length === 0) return
  const guard = parseHostVersion(context.app ?? {})
  if (guard.ok) return
  const notice = buildUnsupportedHostNotice(guard.found)
  context.ui?.toast?.show({
    title: notice.title,
    message: notice.message,
    variant: "warning",
    duration: OPENCODE_V2_NOTICE_DURATION_MS,
  })
}

function isOmoRpcClient(value: unknown): value is OmoTuiRpcClient {
  if (typeof value !== "object" || value === null) return false
  if (!("state" in value) || !("notice" in value) || !("events" in value)) return false
  const { state, notice } = value
  if (typeof state !== "function" || typeof notice !== "function") return false
  const { events } = value
  if (typeof events !== "object" || events === null) return false
  if (!("on" in events) || typeof events.on !== "function") return false
  if (!("subscribe" in events) || typeof events.subscribe !== "function") return false
  return true
}

// The pinned client changes after a server restart, so the contract client
// is resolved from context.client at the moment of every call.
function readOmoRpcClient(context: TuiSetupContext): OmoTuiRpcClient | undefined {
  const candidate: unknown = context.client?.rpc(omoRpcContract)
  if (!isOmoRpcClient(candidate)) return undefined
  return candidate
}

// External clients receive events from every location; a push that carries a
// location foreign to this TUI is ignored, one without a location matches.
function toastPushMatchesLocation(event: OmoToastPushEvent, context: TuiSetupContext): boolean {
  const eventDirectory = event.location?.directory
  if (eventDirectory === undefined) return true
  const ownDirectory = context.location?.directory
  return ownDirectory !== undefined && ownDirectory === eventDirectory
}

function subscribeOmoToastPush(context: TuiSetupContext, delivery: ToastDelivery): (() => void) | undefined {
  const client = readOmoRpcClient(context)
  if (client === undefined) return undefined
  return client.events.on("toast", (event) => {
    if (!toastPushMatchesLocation(event, context)) return undefined
    return delivery.deliver()
  })
}

export async function setupV2Tui(context: TuiSetupContext, deps: TuiSetupDeps = {}): Promise<() => void> {
  tuiSetupModuleMarker.evaluated = true
  const notify = deps.notify ?? ((line: string) => console.warn(line))
  const missing = missingTuiMember(context)
  if (missing !== undefined) {
    logTuiSetup({ supported: false, missing }, notify)
    return () => {}
  }

  showFloorToast(context)
  const scheduler = deps.scheduler ?? realTuiPollScheduler
  const modules = deps.modules ?? tuiModules
  const delivery = createToastDelivery({
    context,
    scheduler,
    notify,
    readState: () => {
      const client = readOmoRpcClient(context)
      if (client === undefined) return Promise.reject(new Error("omo rpc client unavailable"))
      return client.state({})
    },
  })
  const disposeModules = registerTuiModules(context, { showOmoToast: delivery.show }, modules)
  const stopPush = subscribeOmoToastPush(context, delivery)
  logTuiSetup(
    { supported: true, push: stopPush !== undefined, modules: modules.filter((module) => module !== undefined).length },
    notify,
  )
  await delivery.ready

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    disposeModules()
    stopPush?.()
    delivery.dispose()
  }
}
