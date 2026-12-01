import { readFileSync } from "node:fs"
import { describe, expect, it } from "bun:test"

import { POLL_INTERVAL_MS } from "../features/tui-sidebar/constants"
import tuiModule from "../tui"
import { callOpencodeV2TuiSetup, createFakeOmoHost } from "./parity/fake-v2-tui-host"
import { OPENCODE_V2_NOTICE_DURATION_MS } from "./startup-notice"
import type { TuiModuleRegistration } from "./tui/module-list"
import { tuiSetupModuleMarker } from "./tui/module-marker"
import { setupV2Tui } from "./tui/setup"
import { OMO_TOAST_FALLBACK_TITLE } from "./tui/toast-poller"
import type { TuiSetupContext } from "./tui/tui-context-types"
import { omoRpcContract } from "./rpc/contract"
import { opencodeV2Tui } from "./tui-entry"

function requireCleanup(cleanup: void | (() => void)): () => void {
  if (typeof cleanup !== "function") throw new Error("setup returned no cleanup")
  return cleanup
}

describe("OpenCode 2 TUI entry", () => {
  it("#given the V1 tui module and the V2 entry #when their shapes are inspected #then the id, the tui function and the setup function are present", () => {
    // given
    const definition: Record<string, unknown> = tuiModule

    // when / then
    expect(definition["id"]).toBe("oh-my-openagent:tui")
    expect(typeof definition["tui"]).toBe("function")
    expect(typeof definition["setup"]).toBe("function")
    expect(opencodeV2Tui.id).toBe("oh-my-openagent:tui")
    expect(typeof opencodeV2Tui.setup).toBe("function")
  })

  it("#given the entries are loaded #when no host called setup #then the setup module stays unevaluated until a setup call", async () => {
    // given
    tuiSetupModuleMarker.evaluated = false
    await import("./tui-entry")
    const entrySource = readFileSync(new URL("./tui-entry.ts", import.meta.url), "utf8")

    // when: the entry source reaches the setup module only behind a dynamic import
    // then
    expect(tuiSetupModuleMarker.evaluated).toBe(false)
    expect(entrySource).toContain('import("./tui/setup")')
    expect(entrySource).not.toContain('from "./tui/setup"')

    // when
    const host = createFakeOmoHost()
    const cleanup = requireCleanup(await callOpencodeV2TuiSetup(host.context))

    // then
    expect(tuiSetupModuleMarker.evaluated).toBe(true)
    expect(host.definitions[0]).toBe(omoRpcContract)
    cleanup()
  })

  it("#given a client serving two queued toasts #when setup runs and deliveries repeat #then each toast is shown exactly once with the fallback title filled", async () => {
    // given
    const host = createFakeOmoHost({
      toasts: [
        { id: "omo-toast-0001", message: "queued one", variant: "info" },
        { id: "omo-toast-0002", title: "named", message: "queued two", variant: "success", duration: 4_000 },
      ],
    })

    // when
    const cleanup = requireCleanup(await callOpencodeV2TuiSetup(host.context))

    // then
    const messages = host.shown.map((toast) => toast.message)
    expect(messages.slice().sort()).toEqual(["queued one", "queued two"])
    const first = host.shown.find((toast) => toast.message === "queued one")
    expect(first?.title).toBe(OMO_TOAST_FALLBACK_TITLE)
    expect(first?.variant).toBe("info")
    const second = host.shown.find((toast) => toast.message === "queued two")
    expect(second?.title).toBe("named")
    expect(second?.duration).toBe(4_000)
    expect(host.stateReads.count).toBeGreaterThanOrEqual(1)

    // when: the same queue is delivered again, the memory keeps one show per id
    host.queueToast({ id: "omo-toast-0003", message: "pushed", variant: "error" })
    await host.firePush()
    await host.firePush()

    // then
    expect(host.shown.filter((toast) => toast.message === "pushed")).toHaveLength(1)
    expect(host.shown.filter((toast) => toast.message === "queued one")).toHaveLength(1)
    cleanup()
  })

  it("#given an unsupported host version #when setup runs #then exactly one warning floor toast is shown beside the queued toast", async () => {
    // given
    const host = createFakeOmoHost({
      version: "2.3.9",
      toasts: [{ id: "omo-toast-0001", message: "queued", variant: "info" }],
    })

    // when
    const cleanup = requireCleanup(await callOpencodeV2TuiSetup(host.context))

    // then
    expect(host.shown.filter((toast) => toast.variant === "warning")).toHaveLength(1)
    const floor = host.shown.find((toast) => toast.variant === "warning")
    expect(floor?.duration).toBe(OPENCODE_V2_NOTICE_DURATION_MS)
    expect(host.shown.filter((toast) => toast.message === "queued")).toHaveLength(1)
    cleanup()
  })

  it("#given a context without ui.toast #when setup runs #then the log reports unsupported and the cleanup is a no-op", async () => {
    // given
    const lines: string[] = []
    const context: TuiSetupContext = { app: { version: "2.4.1" } }

    // when
    const cleanup = await setupV2Tui(context, { notify: (line) => lines.push(line) })

    // then
    expect(typeof cleanup).toBe("function")
    cleanup()
    const setupLines = lines.filter((line) => line.startsWith("[opencode-v2:tui] setup"))
    expect(setupLines).toHaveLength(1)
    const payload = JSON.parse((setupLines[0] ?? "").slice("[opencode-v2:tui] setup ".length)) as {
      supported: boolean
      missing?: string
    }
    expect(payload.supported).toBe(false)
    expect(payload.missing).toBe("ui.toast")
  })

  it("#given two registered modules #when the cleanup runs #then disposals run in reverse order, absent modules are skipped and the poll stops", async () => {
    // given
    const events: string[] = []
    const modules: (TuiModuleRegistration | undefined)[] = [
      { id: "mod-a", register: () => () => events.push("dispose-a") },
      undefined,
      { id: "mod-b", register: () => () => events.push("dispose-b") },
    ]
    const host = createFakeOmoHost()
    const cleanup = await setupV2Tui(host.context, { modules, scheduler: host.scheduler })
    await host.scheduler.advance(2)
    expect(host.stateReads.count).toBeGreaterThan(0)
    expect(host.scheduler.intervals).toContain(POLL_INTERVAL_MS)

    // when
    const readsAtCleanup = host.stateReads.count
    cleanup()
    await host.scheduler.advance(3)

    // then
    expect(events).toEqual(["dispose-b", "dispose-a"])
    expect(host.pushHandlers).toHaveLength(0)
    expect(host.stateReads.count).toBe(readsAtCleanup)
  })

  it("#given a live push after setup #when the toast event arrives #then the pushed toast is shown once and foreign locations are ignored", async () => {
    // given
    const host = createFakeOmoHost({ location: { directory: "/wt/tui" } })
    const cleanup = requireCleanup(await callOpencodeV2TuiSetup(host.context))
    expect(host.pushHandlers).toHaveLength(1)

    // when
    host.queueToast({ id: "omo-toast-0001", message: "pushed", variant: "error" })
    await host.firePush({ type: "rpc.omo.toast", data: {}, location: { directory: "/wt/tui" } })

    // then
    expect(host.shown.map((toast) => toast.message)).toEqual(["pushed"])

    // when: an event from another location is ignored
    host.queueToast({ id: "omo-toast-0002", message: "elsewhere", variant: "info" })
    await host.firePush({ type: "rpc.omo.toast", data: {}, location: { directory: "/wt/other" } })

    // then
    expect(host.shown.map((toast) => toast.message)).toEqual(["pushed"])

    // when: an event without a location is delivered
    await host.firePush({ type: "rpc.omo.toast", data: {} })

    // then
    expect(host.shown.map((toast) => toast.message)).toEqual(["pushed", "elsewhere"])

    // when: a fresh setup re-serves the queue, the memory was cleared with the cleanup
    const secondCleanup = requireCleanup(await callOpencodeV2TuiSetup(host.context))

    // then
    expect(host.shown.map((toast) => toast.message)).toEqual(["pushed", "elsewhere", "pushed", "elsewhere"])
    secondCleanup()
    cleanup()
  })

  it("#given a client replaced after setup #when a poll tick runs #then the toast push rebinds onto the new client silently", async () => {
    // given: setup is bound to the initial client and logged once
    const host = createFakeOmoHost({
      toasts: [{ id: "omo-toast-0001", message: "initial", variant: "info" }],
    })
    const lines: string[] = []
    const setupLines = (): string[] => lines.filter((line) => line.startsWith("[opencode-v2:tui] setup"))
    const cleanup = await setupV2Tui(host.context, {
      scheduler: host.scheduler,
      notify: (line) => lines.push(line),
    })
    expect(setupLines()).toHaveLength(1)
    expect(host.pushHandlers).toHaveLength(1)

    // when: the host swaps the client the way a server restart replaces it
    host.replaceClient()

    // then: the stale binding still sits armed on the old client before the tick
    expect(host.replacedPushHandlers.at(0)).toHaveLength(1)

    // when: the next poll tick observes the new client
    await host.scheduler.advance(1)

    // then: the old client's registry emptied, the new client's registry holds the push, the log is untouched
    expect(host.replacedPushHandlers.at(0)).toHaveLength(0)
    expect(host.pushHandlers).toHaveLength(1)
    expect(setupLines()).toHaveLength(1)

    // when: a push arrives on the new client
    host.queueToast({ id: "omo-toast-0002", message: "rebound", variant: "info" })
    await host.firePush()

    // then: the push delivers through the rebound subscription
    expect(host.shown.map((toast) => toast.message)).toEqual(["initial", "rebound"])
    cleanup()
  })

  it("#given a state read that rejects #when the poll retries on the next tick #then the queued toast is served and the failure is logged", async () => {
    // given
    const host = createFakeOmoHost({
      toasts: [{ id: "omo-toast-0001", message: "queued", variant: "info" }],
    })
    host.failNextState.value = true
    const lines: string[] = []

    // when
    const cleanup = await setupV2Tui(host.context, {
      scheduler: host.scheduler,
      notify: (line) => lines.push(line),
    })

    // then: the failed initial read keeps the last state, nothing is shown
    expect(host.shown).toHaveLength(0)
    expect(lines.filter((line) => line.startsWith("[opencode-v2:tui] state poll failed"))).toHaveLength(1)

    // when
    await host.scheduler.advance(1)

    // then
    expect(host.shown.map((toast) => toast.message)).toEqual(["queued"])
    cleanup()
  })
})
