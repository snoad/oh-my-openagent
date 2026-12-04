import { expect } from "./bun-test-shim"

import { createV2ClientShim } from "../client/v2-client-shim"
import { createFakeV2Context } from "./fake-v2-context"
import { defineGroup, type ParityRow } from "./rows"
import type { FakeV2Event } from "./fake-v2-registry"
import type { OmoStateSections } from "../rpc/contract"
import { createOmoRpcChannel } from "../rpc/server-side"
import type { ToastScheduler } from "../rpc/toast-queue"

// Wave-5 H-TUI rpc rows: the omo RPC contract between the
// OpenCode 2 server part and TUI part, driven end to end over the fake ctx
// rpc domain: the real server-side module registers the contract, the shim
// enqueues a toast, a state caller sees it, the queue change pushes one
// rpc.omo.toast event, and the toast expires on the injected scheduler.
// The TUI half reaches the contract over its HTTP client; maps IS-9 (the H-TUI group).

const cannedSections: OmoStateSections = {
  agents: { kind: "list", agents: [{ name: "build", status: "busy" }] },
  config: { kind: "valid" },
  jobs: { kind: "none" },
  loop: { kind: "none" },
  roster: { kind: "rows", rows: [{ label: "atlas", model: "opus" }] },
  sidebar: { enabled: true },
}

type ManualTimer = { readonly at: number; callback: () => void; cancelled: boolean }

function createManualScheduler(): ToastScheduler & { readonly advance: (ms: number) => void } {
  let time = 0
  const timers: ManualTimer[] = []
  return {
    now: () => time,
    setTimeout: (callback, ms) => {
      const timer: ManualTimer = { at: time + ms, callback, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    advance: (ms) => {
      time += ms
      for (const timer of [...timers]) {
        if (!timer.cancelled && timer.at <= time) {
          timer.cancelled = true
          timer.callback()
        }
      }
    },
  }
}

async function callOutput(
  ctx: ReturnType<typeof createFakeV2Context>,
  method: string,
): Promise<Record<string, unknown>> {
  const result = await ctx.rpc.call({ rpcID: "omo", method })
  if (result.output === undefined || typeof result.output !== "object") {
    throw new Error(`omo.${method} returned no output object`)
  }
  return result.output as Record<string, unknown>
}

async function checkRpcChannel(): Promise<void> {
  const ctx = createFakeV2Context()
  const scheduler = createManualScheduler()
  const channel = await createOmoRpcChannel({
    ctx,
    directory: ctx.location.directory,
    hostVersion: { version: "1.19.4" },
    readSections: async () => cannedSections,
    scheduler,
  })
  try {
    const shim = createV2ClientShim(ctx, { log: () => {} })

    const stateBefore = await callOutput(ctx, "state")
    expect(stateBefore.agents).toEqual(cannedSections.agents)
    expect(stateBefore.config).toEqual(cannedSections.config)
    expect(stateBefore.roster).toEqual(cannedSections.roster)
    expect(stateBefore.sidebar).toEqual(cannedSections.sidebar)
    expect((stateBefore.toasts as unknown[]).length).toBe(0)

    const notice = await callOutput(ctx, "notice")
    expect(notice.show).toBe(true)

    const pushed: FakeV2Event[] = []
    const iterator = ctx.event.subscribe({ types: ["rpc.omo.toast"] })[Symbol.asyncIterator]()
    const collect = (async () => {
      for (;;) {
        const result = await iterator.next()
        if (result.done) return
        pushed.push(result.value)
      }
    })()

    const shown = await shim.tui.showToast({ body: { message: "row toast", variant: "info", duration: 500 } })
    expect(shown.data).toBe(true)

    const stateWithToast = await callOutput(ctx, "state")
    const toasts = stateWithToast.toasts as Array<{ id: string; message: string }>
    expect(toasts.map((toast) => toast.message)).toEqual(["row toast"])
    expect(typeof toasts[0]?.id).toBe("string")

    // The enqueue pushed exactly one event; the state calls pushed none.
    await iterator.return?.()
    await collect
    expect(pushed.length).toBe(1)
    expect(pushed[0]?.type).toBe("rpc.omo.toast")
    expect(pushed[0]?.data).toEqual({})

    scheduler.advance(500 + 60_000)
    const stateAfterExpiry = await callOutput(ctx, "state")
    expect((stateAfterExpiry.toasts as unknown[]).length).toBe(0)
  } finally {
    await channel.dispose()
  }
}

export const hTuiRpcRows: ParityRow[] = defineGroup("H-TUI-RPC", [
  {
    suffix: "CHANNEL",
    title:
      "the omo rpc contract serves the roster state, the floor notice and queued toasts over the fake ctx rpc domain",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkRpcChannel,
  },
])
