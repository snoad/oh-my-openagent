import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createV2ClientShim } from "../client/v2-client-shim"
import { createFakeV2Context, type FakeV2Context } from "../parity/fake-v2-context"
import type { FakeV2Event } from "../parity/fake-v2-registry"
import { resetOmoToastSinksForTesting, toastSinkFor } from "./channel-registry"
import type { OmoStateSections } from "./contract"
import { createOmoRpcChannel, v2RpcChannelAdapterRegistration, type V2OmoRpcChannel } from "./server-side"
import { readOmoStateSections, sidebarGateOf } from "./state-sections"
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

// One macrotask boundary so an already-rejected emit promise settles before
// the assertion (no fixed sleeps).
function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

const TOAST_LOG_MARKER = "[opencode-v2] toast"

const cannedSections: OmoStateSections = {
  agents: { kind: "list", agents: [{ name: "build", status: "busy" }] },
  config: { kind: "valid" },
  jobs: { kind: "none" },
  loop: { kind: "none" },
  roster: { kind: "rows", rows: [{ label: "sisyphus", model: "glm" }] },
  sidebar: { enabled: true },
}

// The V1 roster readers walk the config chain up to HOME, so the real-read
// test isolates HOME in a throwaway dir (the roster-resolver.test.ts pattern).
async function withIsolatedHome<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = join(tmpdir(), `omo-v2-rpc-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const home = process.env.HOME
  mkdirSync(root, { recursive: true })
  process.env.HOME = root
  try {
    return await run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
    if (home === undefined) delete process.env.HOME
    else process.env.HOME = home
  }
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
    readonly onEmitError?: (error: unknown) => void
  },
): Promise<V2OmoRpcChannel> {
  return createOmoRpcChannel({
    ctx,
    directory: ctx.location.directory,
    hostVersion: overrides?.hostVersion,
    readSections: overrides?.readSections ?? (async () => cannedSections),
    scheduler: overrides?.scheduler,
    onEmitError: overrides?.onEmitError,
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
      expect(state.roster).toEqual(cannedSections.roster)
      expect(state.sidebar).toEqual(cannedSections.sidebar)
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
      const failed = ctx.rpc.call({ rpcID: "omo", method: "state" })

      // then the caller observes the pinned client throw shape and the channel stays registered
      await expect(failed).rejects.toEqual({
        type: "unavailable",
        message: "omo state unavailable",
        data: { message: "sections read boom" },
      })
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

    it("emits exactly one rpc.omo.toast event per enqueued toast and none for state calls", async () => {
      // given
      const ctx = createFakeV2Context()
      const channel = await startChannel(ctx)
      const shim = createV2ClientShim(ctx, { log: () => {} })
      const received: FakeV2Event[] = []
      const iterator = ctx.event.subscribe({ types: ["rpc.omo.toast"] })[Symbol.asyncIterator]()
      const collect = (async () => {
        for (;;) {
          const result = await iterator.next()
          if (result.done) return
          received.push(result.value)
        }
      })()

      // when one toast is enqueued and two state calls are served
      await shim.tui.showToast({ body: { message: "pushed", variant: "info" } })
      await stateOutputOf(ctx)
      await stateOutputOf(ctx)
      await iterator.return?.()
      await collect

      // then the queue change pushed one event and the state reads pushed none
      expect(received.length).toBe(1)
      expect(received[0]?.type).toBe("rpc.omo.toast")
      expect(received[0]?.data).toEqual({})
      await channel.dispose()
    })

    it("keeps the enqueue intact when the toast emit rejects, and reports to the injected sink", async () => {
      // given
      const ctx = createFakeV2Context()
      const originalRegister = ctx.rpc.register.bind(ctx.rpc)
      const emitFailure = new Error("emit transport boom")
      ctx.rpc.register = async (definition, handlers) => {
        const registration = await originalRegister(definition, handlers)
        return {
          dispose: registration.dispose,
          events: {
            emit: async () => {
              throw emitFailure
            },
          },
        }
      }
      const emitErrors: unknown[] = []
      const channel = await startChannel(ctx, { onEmitError: (error) => emitErrors.push(error) })
      const shim = createV2ClientShim(ctx, { log: () => {} })

      // when the shim enqueues a toast whose emit rejects
      const shown = await shim.tui.showToast({ body: { message: "rejected push", variant: "error" } })

      // then the enqueue answered true and the toast still reached the queue
      expect(shown.data).toBe(true)
      const state = await stateOutputOf(ctx)
      expect((state.toasts as Array<{ message: string }>).map((toast) => toast.message)).toEqual(["rejected push"])

      // and the rejection reached the injected logging sink exactly once
      await yieldMacrotask()
      expect(emitErrors.length).toBe(1)
      expect(emitErrors[0]).toBe(emitFailure)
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

    it("serves the roster and sidebar sections from the same directory read", async () => {
      // given: a throwaway HOME so the config chain reads no real user config
      await withIsolatedHome(async () => {
        const ctx = createFakeV2Context()
        const channel = await startChannel(ctx, {
          readSections: () => readOmoStateSections({ directory: ctx.location.directory }),
        })

        // when
        const state = await stateOutputOf(ctx)

        // then: the V1 readView sections plus the two task-38 keys
        expect(["rows", "empty"]).toContain(state.roster?.kind)
        expect(state.sidebar).toEqual({ enabled: true })
        expect(state.config).toBeDefined()
        await channel.dispose()
      })
    })

    it("derives the sidebar gate from the V1 tui.sidebar.enabled config field", () => {
      // given / when / then
      expect(sidebarGateOf({})).toEqual({ enabled: true })
      expect(sidebarGateOf({ tui: { sidebar: { enabled: true } } })).toEqual({ enabled: true })
      expect(sidebarGateOf({ tui: { sidebar: { enabled: false } } })).toEqual({ enabled: false })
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
