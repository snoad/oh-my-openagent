import { viewKey } from "../../features/tui-sidebar/compute-view"
import { POLL_INTERVAL_MS } from "../../features/tui-sidebar/constants"
import { buildViewNodes } from "../../features/tui-sidebar/render-view"
import type { SidebarView } from "../../features/tui-sidebar/state-types"
import type { OmoStateOutput } from "../rpc/contract"
import { materialize } from "./roster-materializer"
import { isSolidRuntime, themeOf } from "./roster-runtime"
import type {
  RosterMarker,
  RosterModuleOptions,
  RosterSolidNode,
  RosterSolidRuntime,
  RosterTheme,
} from "./roster-types"
import { rosterErrorView, sidebarViewFromState } from "./roster-view-model"
import type { TuiModuleDeps } from "./module-list"
import { realTuiPollScheduler } from "./toast-poller"
import { readOmoRpcClient } from "./toast-push"
import type { TuiSetupContext, TuiSlotClaim } from "./tui-context-types"

// The V2 sidebar roster (plan task 38, GAP-9). One module registration: the
// omo contract client is resolved from context.client at every call, the
// first omo.state() read decides the V1 tui.sidebar.enabled gate, then the
// module claims the sidebar.content slot (append) and renders the view with
// the V1 materializer pattern against the structural solid runtime loaded
// the way src/tui.ts loads it (a dynamic import inside the register path).
// Refresh polls omo.state() at the V1 sidebar interval on an injected
// scheduler and re-reads whenever the ctx.data agent cache fires
// agent.updated; the claim is re-registered only when the rendered content
// (view key or failure row) changed, which is what repaints the slot. A
// rejected read shows one error row carrying the failure on top of the last
// good view, reported once per failure streak like the toast poller, while
// the poll keeps its interval (no tight loop). Every registration outcome
// emits exactly one marker line. Nothing throws into the host.

const MARKER_PREFIX = "[opencode-v2:tui] roster"
const POLL_FAILED_PREFIX = "[opencode-v2:tui] roster poll failed"
const POLL_RECOVERED_PREFIX = "[opencode-v2:tui] roster poll recovered"
const ROSTER_SLOT = "sidebar.content"
const ROSTER_PLACEMENT = "append"

// Loaded the way src/tui.ts loads @opentui/solid: dynamically, inside the
// register path, resolved by the host process; a static import would break
// the lazy entry. The module namespace stays unknown and is narrowed
// structurally, so the host's OpenTUI version never meets the repo pin.
async function loadSolidRuntime(): Promise<RosterSolidRuntime | undefined> {
  const mod: unknown = await import("@opentui/solid").catch(() => null)
  return isSolidRuntime(mod) ? mod : undefined
}

export function registerSidebarRoster(
  context: TuiSetupContext,
  _deps: TuiModuleDeps,
  options: RosterModuleOptions = {},
): () => void {
  const notify = options.notify ?? ((line: string) => console.warn(line))
  const scheduler = options.scheduler ?? realTuiPollScheduler
  const loadSolid = options.loadSolid ?? loadSolidRuntime
  const render = (): unknown => renderCurrent()
  let disposed = false
  let unregisterSlot: (() => void) | undefined
  let cancelPoll: (() => void) | undefined
  let unsubscribeData: (() => void) | undefined
  let solid: RosterSolidRuntime | undefined
  let theme: RosterTheme | undefined
  let lastGoodView: SidebarView | undefined
  let failureMessage: string | undefined
  let failuresInARow = 0
  let renderedSignature: string | undefined
  let inFlight = false

  const marker = (outcome: RosterMarker): void => {
    notify(`${MARKER_PREFIX} ${JSON.stringify(outcome)}`)
  }

  const readState = async (): Promise<OmoStateOutput> => {
    const client = readOmoRpcClient(context)
    if (client === undefined) throw new Error("omo rpc client unavailable")
    return client.state({})
  }

  const renderCurrent = (): RosterSolidNode => {
    if (solid === undefined) return undefined
    const themeSlice = theme ?? {}
    const viewNodes = lastGoodView === undefined ? [] : buildViewNodes(lastGoodView, themeSlice)
    const nodes =
      failureMessage === undefined ? viewNodes : [...rosterErrorView(failureMessage, themeSlice), ...viewNodes]
    return materialize(nodes, solid)
  }

  const renderSignature = (): string =>
    JSON.stringify([lastGoodView === undefined ? null : viewKey(lastGoodView), failureMessage ?? null])

  const claimSlot = (): void => {
    unregisterSlot?.()
    const claim: TuiSlotClaim = { append: ROSTER_SLOT, render }
    unregisterSlot = context.ui?.slot?.(claim)
  }

  const refresh = async (): Promise<void> => {
    if (disposed || inFlight) return
    inFlight = true
    try {
      const state = await readState()
      if (failuresInARow > 0) {
        notify(`${POLL_RECOVERED_PREFIX} (${String(failuresInARow)} in a row)`)
      }
      failuresInARow = 0
      failureMessage = undefined
      const nextView = sidebarViewFromState(state)
      if (lastGoodView === undefined || viewKey(nextView) !== viewKey(lastGoodView)) {
        lastGoodView = nextView
      }
    } catch (error) {
      failuresInARow += 1
      const message = error instanceof Error ? error.message : String(error)
      if (failureMessage !== message) {
        failureMessage = message
        notify(`${POLL_FAILED_PREFIX} (${String(failuresInARow)} in a row): ${message}`)
      }
    } finally {
      inFlight = false
    }
    if (disposed) return
    const signature = renderSignature()
    if (signature !== renderedSignature) {
      renderedSignature = signature
      claimSlot()
    }
  }

  const tick = async (): Promise<void> => {
    if (disposed) return
    await refresh()
    schedule()
  }

  const schedule = (): void => {
    if (disposed) return
    cancelPoll = scheduler.setTimeout(tick, POLL_INTERVAL_MS)
  }

  const bail = (reason: string): void => {
    marker({ registered: false, slot: ROSTER_SLOT, placement: ROSTER_PLACEMENT, reason })
  }

  const init = async (): Promise<void> => {
    if (readOmoRpcClient(context) === undefined) {
      bail("client-unavailable")
      return
    }
    let state: OmoStateOutput
    try {
      state = await readState()
    } catch {
      bail("state-unavailable")
      return
    }
    if (state.sidebar?.enabled === false) {
      bail("sidebar-disabled")
      return
    }
    if (context.ui?.slot === undefined || context.ui.slot === null) {
      bail("slot-unavailable")
      return
    }
    if (disposed) return
    solid = await loadSolid()
    if (solid === undefined) {
      bail("solid-unavailable")
      return
    }
    if (disposed) return
    theme = themeOf(context)
    lastGoodView = sidebarViewFromState(state)
    renderedSignature = renderSignature()
    claimSlot()
    unsubscribeData = context.data?.on("agent.updated", () => refresh())
    marker({ registered: true, slot: ROSTER_SLOT, placement: ROSTER_PLACEMENT, mode: lastGoodView.kind })
    schedule()
  }

  void init().catch((error) => {
    notify(`${MARKER_PREFIX} init failed: ${error instanceof Error ? error.message : String(error)}`)
  })

  return () => {
    if (disposed) return
    disposed = true
    cancelPoll?.()
    unsubscribeData?.()
    unregisterSlot?.()
  }
}
