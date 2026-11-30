import { beforeEach, describe, expect, test } from "bun:test"

import { createPluginModule } from "../../testing/create-plugin-module"
import { createFakeV2Context } from "../parity/fake-v2-context"
import { createFakeV2SideEffects } from "../parity/fake-v2-side-effects"
import { createFirstSessionGate, type FirstSessionGate, type V2RuntimeClock } from "./first-session-gate"
import { startV2Runtime, type V2EngineHooks, type V2EngineServer } from "./start-v2-runtime"
import { resetV2ProcessStateForTesting } from "./v2-runtime-deps"

// A hand-advanced clock: no real waiting, the bounds are exercised by moving
// the clock past them.
function createManualClock(start = 0): { readonly clock: V2RuntimeClock; readonly advance: (ms: number) => void } {
  let now = start
  const timers: Array<{ at: number; fire: () => void; cancelled: boolean }> = []
  return {
    clock: {
      now: () => now,
      setTimeout: (callback, ms) => {
        const timer = { at: now + ms, fire: callback, cancelled: false }
        timers.push(timer)
        return () => {
          timer.cancelled = true
        }
      },
    },
    advance(ms) {
      const target = now + ms
      for (;;) {
        const pending = timers.filter((timer) => !timer.cancelled && timer.at <= target).sort((a, b) => a.at - b.at)[0]
        if (pending === undefined) break
        pending.cancelled = true
        now = Math.max(now, pending.at)
        pending.fire()
      }
      now = target
    },
  }
}

function pendingAdmission(gate: FirstSessionGate): {
  readonly result: Promise<void>
  readonly ran: { value: boolean }
} {
  const ran = { value: false }
  const result = gate.admission({
    verify: async () => {
      ran.value = true
    },
  })
  return { result, ran }
}

// Bun attaches .rejects handlers lazily at await, so a rejection that fires
// first surfaces as an unhandled rejection. Capture the error through a
// handler attached before the rejection instead.
function captureRejection(promise: Promise<void>): {
  readonly settled: Promise<void>
  readonly error: { value: Error | undefined }
} {
  const error = { value: undefined as Error | undefined }
  const settled = promise.catch((caught: unknown) => {
    error.value = caught instanceof Error ? caught : new Error(String(caught))
  })
  return { settled, error }
}

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

describe("createFirstSessionGate", () => {
  test("#given an unresolved setup #when setup completes #then the waiting admission runs the verify inside the churn window", async () => {
    const { clock, advance } = createManualClock()
    const gate = createFirstSessionGate({ clock, churnWindowMs: 15_000, holdBoundMs: 30_000 })
    const { result, ran } = pendingAdmission(gate)
    expect(ran.value).toBe(false)
    gate.setupComplete()
    await result
    expect(ran.value, "the admission verified inside the churn window").toBe(true)
    expect(gate.withinChurnWindow()).toBe(true)
    advance(15_000)
    expect(gate.withinChurnWindow()).toBe(false)
  })

  test("#given the hold bound elapses before setup #when the admission waits #then it rejects loudly", async () => {
    const { clock, advance } = createManualClock()
    const gate = createFirstSessionGate({ clock, churnWindowMs: 15_000, holdBoundMs: 30_000 })
    const { result } = pendingAdmission(gate)
    const { settled, error } = captureRejection(result)
    advance(30_000)
    await settled
    expect(error.value?.message).toContain("the location's plugin setup did not complete within 30000ms")
  })

  test("#given a failed setup #when an admission waits or arrives #then it rejects with the boot failure", async () => {
    const { clock } = createManualClock()
    const gate = createFirstSessionGate({ clock, churnWindowMs: 15_000, holdBoundMs: 30_000 })
    const waiting = pendingAdmission(gate)
    const late = gate.admission({
      verify: async () => undefined,
    })
    const waitingCapture = captureRejection(waiting.result)
    const lateCapture = captureRejection(late)
    gate.setupFailed(new Error("pr6 boot broke"))
    await waitingCapture.settled
    await lateCapture.settled
    expect(waitingCapture.error.value?.message).toContain("pr6 boot broke")
    expect(lateCapture.error.value?.message).toContain("the plugin setup failed before the registrations settled")
  })

  test("#given the runtime stops #when an admission waits #then it rejects instead of hanging", async () => {
    const { clock } = createManualClock()
    const gate = createFirstSessionGate({ clock, churnWindowMs: 15_000, holdBoundMs: 30_000 })
    const { result } = pendingAdmission(gate)
    const { settled, error } = captureRejection(result)
    gate.dispose()
    await settled
    expect(error.value?.message).toContain("the runtime stopped while an admission was waiting")
  })

  test("#given the churn window closed #when an admission arrives #then the verify is skipped", async () => {
    const { clock, advance } = createManualClock()
    const gate = createFirstSessionGate({ clock, churnWindowMs: 15_000, holdBoundMs: 30_000 })
    gate.setupComplete()
    advance(15_001)
    const { result, ran } = pendingAdmission(gate)
    await result
    expect(ran.value, "a steady-state admission pays no verify").toBe(false)
  })
})

async function waitForPromptHookRegistration(
  ctx: ReturnType<typeof createFakeV2Context>,
  deadlineMs = 30_000,
): Promise<void> {
  const startedAt = Date.now()
  while (!ctx.__calls.some((call) => call.op === "session.hook")) {
    if (Date.now() - startedAt > deadlineMs) throw new Error("the prompt hook never registered")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function fakeGateContext(directory: string): ReturnType<typeof createFakeV2Context> {
  return createFakeV2Context({
    location: { directory, project: { id: `prj_${directory.replaceAll("/", "_")}`, directory, canonical: directory } },
  })
}

describe("first-session gate over the real engine", () => {
  test("#given the churn window closed #when a prompt is admitted #then no registration pass runs for it", async () => {
    const ctx = fakeGateContext("/tmp/fake-v2-pr6-gate-idle")
    const manual = createManualClock()
    const runtime = await startV2Runtime(ctx, {
      sideEffects: createFakeV2SideEffects(),
      clock: manual.clock,
    })
    try {
      expect(runtime.firstSessionGate).toBeDefined()
      manual.advance(16_000)
      const planBefore = runtime.planSource?.getPlan()
      await ctx.session.create({ id: "ses_gate_idle" })
      await ctx.__fire("session", "prompt", {
        sessionID: "ses_gate_idle",
        messageID: "msg_gate_idle",
        prompt: { text: "Reply with exactly: OQA_GATE_FINAL" },
        delivery: "steer",
      })
      expect(runtime.planSource?.getPlan()).toBe(planBefore)
    } finally {
      await runtime.stop()
    }
  }, 60_000)

  test("#given the engine's config pipeline stalls past the hold bound #when a prompt is admitted #then the admission rejects loudly and a later one succeeds", async () => {
    const ctx = fakeGateContext("/tmp/fake-v2-pr6-gate-bound")
    const manual = createManualClock()
    let stalledOnce = false
    const booting = startV2Runtime(ctx, {
      sideEffects: createFakeV2SideEffects(),
      clock: manual.clock,
      engineFactory: (overrides) => {
        const module = createPluginModule(overrides)
        const server = module.server as unknown as V2EngineServer
        return {
          id: module.id,
          server: async (input, options) => {
            const hooks = await server(input, options)
            return {
              ...hooks,
              config: async (config: Parameters<NonNullable<V2EngineHooks["config"]>>[0]) => {
                if (!stalledOnce) {
                  stalledOnce = true
                  await new Promise<void>((resolve) => manual.clock.setTimeout(resolve, 31_000))
                }
                await hooks.config?.(config)
              },
            }
          },
        }
      },
    })
    let runtime: Awaited<typeof booting> | undefined
    try {
      await waitForPromptHookRegistration(ctx)
      await ctx.session.create({ id: "ses_gate_bound" })
      const rejected = ctx.__fire("session", "prompt", {
        sessionID: "ses_gate_bound",
        messageID: "msg_gate_bound",
        prompt: { text: "Reply with exactly: OQA_BOUND_FINAL" },
        delivery: "steer",
      })
      const rejectedCapture = captureRejection(rejected as Promise<unknown>)
      manual.advance(30_500)
      await rejectedCapture.settled
      expect(rejectedCapture.error.value?.message).toContain(
        "the location's plugin setup did not complete within 30000ms",
      )
      manual.advance(600)
      runtime = await booting
      const accepted = await ctx.__fire("session", "prompt", {
        sessionID: "ses_gate_bound",
        messageID: "msg_gate_bound_2",
        prompt: { text: "Reply with exactly: OQA_BOUND_FINAL_2" },
        delivery: "steer",
      })
      expect(accepted.prompt.text).toBe("Reply with exactly: OQA_BOUND_FINAL_2")
    } finally {
      runtime = await booting.catch(() => undefined)
      await runtime?.stop()
    }
  }, 120_000)
})
