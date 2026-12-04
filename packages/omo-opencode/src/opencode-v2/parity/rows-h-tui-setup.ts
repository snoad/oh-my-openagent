import { expect } from "./bun-test-shim"

import { omoRpcContract } from "../rpc/contract"
import { tuiSetupModuleMarker } from "../tui/module-marker"
import { callOpencodeV2TuiSetup, createFakeOmoHost } from "./fake-v2-tui-host"
import { defineGroup, type ParityRow } from "./rows"

// Wave-5 H-TUI setup row: the rewritten V2 tui entry
// evaluates the setup modules only when a host calls setup, serves the two
// queued toasts exactly once each beside the floor toast of an unsupported
// host, delivers the matching-location push once, and its cleanup stops the
// push. Covers the missing TUI rpc surface and the unsupported-host floor
// toast policy; maps IS-9 (the H-TUI group) and IS-15 (the version-floor
// toast on the TUI).

async function checkTuiLazySetup(): Promise<void> {
  const host = createFakeOmoHost({
    version: "2.3.9",
    location: { directory: "/wt/tui-row" },
    toasts: [
      { id: "omo-toast-0001", message: "row queued one", variant: "info" },
      { id: "omo-toast-0002", title: "row named", message: "row queued two", variant: "success" },
    ],
  })

  tuiSetupModuleMarker.evaluated = false
  const cleanup = await callOpencodeV2TuiSetup(host.context)
  expect(tuiSetupModuleMarker.evaluated, "the entry setup did not evaluate the setup module").toBe(true)
  expect(host.definitions.length).toBeGreaterThan(0)
  expect(host.definitions[0]).toBe(omoRpcContract)

  expect(host.shown.filter((toast) => toast.variant === "warning")).toHaveLength(1)
  expect(host.shown.filter((toast) => toast.message === "row queued one")).toHaveLength(1)
  expect(host.shown.filter((toast) => toast.message === "row queued two")).toHaveLength(1)

  host.queueToast({ id: "omo-toast-0003", message: "row pushed", variant: "error" })
  await host.firePush({ type: "rpc.omo.toast", data: {}, location: { directory: "/wt/tui-row" } })
  await host.firePush({ type: "rpc.omo.toast", data: {}, location: { directory: "/wt/tui-row" } })
  expect(host.shown.filter((toast) => toast.message === "row pushed")).toHaveLength(1)

  host.queueToast({ id: "omo-toast-0004", message: "row elsewhere", variant: "info" })
  await host.firePush({ type: "rpc.omo.toast", data: {}, location: { directory: "/wt/other" } })
  expect(host.shown.filter((toast) => toast.message === "row elsewhere")).toHaveLength(0)

  if (typeof cleanup !== "function") throw new Error("the entry setup returned no cleanup")
  const readsAtCleanup = host.stateReads.count
  cleanup()
  host.queueToast({ id: "omo-toast-0005", message: "row after cleanup", variant: "info" })
  await host.firePush({ type: "rpc.omo.toast", data: {} })
  expect(host.shown.filter((toast) => toast.message === "row after cleanup")).toHaveLength(0)
  expect(host.stateReads.count).toBe(readsAtCleanup)
}

export const hTuiSetupRows: ParityRow[] = defineGroup("H-TUI-SETUP", [
  {
    suffix: "LAZY-SETUP",
    title:
      "the V2 tui entry evaluates the setup modules only on a host setup call, serves queued toasts once each with the floor toast, and its cleanup stops the push",
    kind: "hermetic",
    is: ["IS-9", "IS-15"],
    wave: 5,
    status: "checked",
    check: checkTuiLazySetup,
  },
])
