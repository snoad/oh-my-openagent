import { afterEach, describe, expect, it } from "bun:test"

import { createV2ClientShim } from "../client/v2-client-shim"
import { createFakeV2Context, type FakeV2Context } from "../parity/fake-v2-context"
import { resetOmoToastSinksForTesting, toastSinkFor } from "./channel-registry"
import type { OmoStateSections } from "./contract"
import { createOmoRpcChannel, v2RpcChannelAdapterRegistration, type V2OmoRpcChannel } from "./server-side"
import type { ToastScheduler } from "./toast-queue"

// Manual time: the test advances the injected scheduler (no real timers).
type ManualTimer = { readonly at: number; callback: () => void; cancelled: boolean }

function createManualScheduler(start = 0): ToastScheduler & { readonly advance: (ms: number) => void } {
  let time = start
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

// The omo RPC channel (plan task 36 of the opencode-v2-compat plan): method
// dispatch over the fake ctx rpc domain, the shim showToast routing, the
// no-TUI log behavior, caller isolation, and the runtime adapter cleanup.

const TOAST_LOG_MARKER = "[opencode-v2] toast"

const cannedSections: OmoStateSections = {
  agents: { kind: "list", agents: [{ name: "build", status: "busy" }] },
  config: { kind: "valid" },
  jobs: { kind: "none" },
  loop: { kind: "none" },
}

async function stateOutputOf(ctx: FakeV2Context): Promise<Record<string, unknown>> {
  const result = await ctx.rpc.call({ rpcID: "omo", method: "state" })
  if (result.output === undefined || typeof result.output !== "object") {
    throw new Error("omo.state returned no output object")
  }
  return result.output as Record<string, unknown>
}

async function noticeOutputOf(ctx: FakeV2Context): Promise<Record<string, unknown>> {
  const result = await ctx.rpc.call({ rpcID: "omo", method: "notice" })
  if (result.output === undefined || typeof result.output !== "object") {
    throw new Error("omo.notice returned no output object")
  }
  return result.output as Record<string, unknown>
}

async function startChannel(
  ctx: FakeV2Context,
  overrides?: {
    readonly readSections?: () => Promise<OmoStateSections>
    readonly hostVersion?: { readonly version?: string }
    readonly scheduler?: ToastScheduler
  },
): Promise<V2OmoRpcChannel> {
  return createOmoRpcChannel({
    ctx,
    directory: ctx.location.directory,
    hostVersion: overrides?.hostVersion,
    readSections: overrides?.readSections ?? (async () => cannedSections),
    scheduler: overrides?.scheduler,
  })
}

const fakeRuntime = () => ({
  directory: "/tmp/fake-v2",
  engine: {},
  tracker: { releasedDeps: new Set<never>(), sharedHandles: [] },
  abort: new AbortController(),
  subscriptions: [] as Array<{ readonly stop: () => Promise<void> }>,
  stopped: false,
  stop: () => Promise.resolve(),
})

describe("omo rpc channel", () => {
  afterEach(() => {
    resetOmoToastSinksForTesting()
  })

  describe("#given a registered channel over the fake ctx", () => {
    it("dispatches omo.state and omo.notice through the ctx rpc domain", async () => {
      // given
      const ctx = createFakeV2Context()
      const channel = await startChannel(ctx, { hostVersion: { version: "2.4.1" } })

      // when
      const state = await stateOutputOf(ctx)
      const notice = await noticeOutputOf(ctx)

      // then
      expect(state.agents).toEqual(cannedSections.agents)
      expect(state.config).toEqual(cannedSections.config)
      expect(state.jobs).toEqual(cannedSections.jobs)
      expect(state.loop).toEqual(cannedSections.loop)
      expect(Array.isArray(state.toasts)).toBe(true)
      expect(notice).toEqual({ show: false })
      expect(ctx.__calls.filter((call) => call.op === "rpc.call").length).toBeGreaterThanOrEqual(2)
      await channel.dispose()
    })

    it("answers the floor notice state for a host below the floor", async () => {
      // given
      const ctx = createFakeV2Context()
      const channel = await startChannel(ctx, { hostVersion: { version: "1.19.4" } })

      // when
      const notice = await noticeOutputOf(ctx)

      // then
      expect(notice.show).toBe(true)
      expect(notice.duration).toBe(15_000)
      await channel.dispose()
    })

    it("routes each shim showToast call to exactly one queued toast with a unique id", async () => {
      // given
      const ctx = createFakeV2Context()
      const logs: Array<[string, unknown]> = []
      const channel = await startChannel(ctx)
      const shim = createV2ClientShim(ctx, { log: (message, detail) => logs.push([message, detail]) })

      // when
      await shim.tui.showToast({ body: { message: "first", variant: "info" } })
      await shim.tui.showToast({ body: { message: "second", variant: "error", duration: 1_000 } })

      // then
      const state = await stateOutputOf(ctx)
      const toasts = state.toasts as Array<Record<string, unknown>>
      expect(toasts.length).toBe(2)
      expect(new Set(toasts.map((toast) => toast.id)).size).toBe(2)
      expect(toasts[0]?.message).toBe("first")
      expect(toasts[1]?.duration).toBe(1_000)
      expect(logs.length).toBe(2)
      expect(logs.every(([message]) => message === TOAST_LOG_MARKER)).toBe(true)
      await channel.dispose()
    })

    it("logs every toast with the log marker when no TUI channel is attached", async () => {
      // given
      const ctx = createFakeV2Context({
        location: {
          directory: "/tmp/fake-v2-no-channel",
          project: { id: "prj_x", directory: "/tmp/fake-v2-no-channel", canonical: "/tmp/fake-v2-no-channel" },
        },
      })
      const logs: Array<[string, unknown]> = []
      const shim = createV2ClientShim(ctx, { log: (message, detail) => logs.push([message, detail]) })

      // when
      const result = await shim.tui.showToast({ body: { message: "orphan", variant: "info" } })

      // then
      expect(result.data).toBe(true)
      expect(logs.length).toBe(1)
      expect(logs[0]?.[0]).toBe(TOAST_LOG_MARKER)
      expect(toastSinkFor(ctx.location.directory)).toBeUndefined()
    })

    it("keeps the server part intact when a state caller rejects, and serves the next caller", async () => {
      // given
      const ctx = createFakeV2Context()
      let sectionsFailures = 0
      const channel = await startChannel(ctx, {
        readSections: async () => {
          if (sectionsFailures === 0) {
            sectionsFailures += 1
            throw new Error("sections read boom")
          }
          return cannedSections
        },
      })
      const shim = createV2ClientShim(ctx, { log: () => {} })
      await shim.tui.showToast({ body: { message: "survivor", variant: "warning" } })

      // when the first caller's state read rejects inside the handler
      const failed = await ctx.rpc.call({ rpcID: "omo", method: "state" })

      // then the caller receives the error object and the channel stays registered
      expect(failed.output).toEqual({ data: { message: "sections read boom" } })
      expect(toastSinkFor(ctx.location.directory)).toBeDefined()

      // when the next caller asks again
      const state = await stateOutputOf(ctx)
      const toasts = state.toasts as Array<Record<string, unknown>>

      // then the queued toast survives the failed caller and the sections serve
      expect(sectionsFailures).toBe(1)
      expect(toasts.map((toast) => toast.message)).toEqual(["survivor"])
      expect(state.agents).toEqual(cannedSections.agents)
      await channel.dispose()
    })

    it("expires a routed toast from omo.state on the injected scheduler", async () => {
      // given
      const ctx = createFakeV2Context()
      const scheduler = createManualScheduler()
      const channel = await startChannel(ctx, { scheduler })
      const shim = createV2ClientShim(ctx, { log: () => {} })
      await shim.tui.showToast({ body: { message: "fleeting", variant: "info", duration: 500 } })

      // when the toast window passes on the injected scheduler
      scheduler.advance(500 + 60_000)
      const state = await stateOutputOf(ctx)

      // then
      expect((state.toasts as unknown[]).length).toBe(0)
      await channel.dispose()
    })

    it("registers the contract through the adapter and cleans up on runtime stop", async () => {
      // given
      const ctx = createFakeV2Context()
      const runtime = fakeRuntime()

      // when
      await v2RpcChannelAdapterRegistration.register({ ctx, runtime })

      // then
      const registerCall = ctx.__calls.find((call) => call.op === "rpc.register")
      expect(registerCall).toBeDefined()
      expect((registerCall?.args[0] as { id?: string }).id).toBe("omo")
      expect(runtime.subscriptions?.length).toBe(1)
      expect(toastSinkFor(ctx.location.directory)).toBeDefined()

      // when the runtime stops the subscription
      await runtime.subscriptions?.[0]?.stop()

      // then the sink is gone and the fake rpc domain no longer dispatches omo
      expect(toastSinkFor(ctx.location.directory)).toBeUndefined()
      const dispatch = ctx.rpc.call({ rpcID: "omo", method: "state" })
      await expect(dispatch).rejects.toThrow()
    })
  })
})
