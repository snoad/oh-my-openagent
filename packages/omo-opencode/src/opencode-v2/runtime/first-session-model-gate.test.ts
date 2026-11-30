import { beforeEach, describe, expect, test } from "bun:test"

import { buildModelMirror, buildProviderMirror } from "../registration/provider-model-contributions"
import { createFakeV2Context, type FakeV2Context } from "../parity/fake-v2-context"
import { createFakeV2SideEffects } from "../parity/fake-v2-side-effects"
import type { FakeRegistration } from "../parity/fake-v2-registry"
import type { V2RuntimeClock } from "./first-session-gate"
import { startV2Runtime, type V2EngineHooks, type V2EngineServer, type V2RuntimeDeps } from "./start-v2-runtime"
import { resetV2ProcessStateForTesting } from "./v2-runtime-deps"
import { createPluginModule } from "../../testing/create-plugin-module"

// The second variant of the CI first-session race (parity run 46477285238,
// FAIL L-03 L-04 L-07 L-08 L-16): the host model registry materializes the
// configured default model AFTER the location's first prompt, and the host's
// own Model.default then serves the first available text model
// (opencode/big-pickle) instead of openai/gpt-fake. These tests drive the
// real engine over the hermetic fake ctx and pin that the first admission
// waits, inside the existing first-session hold, until the registry can
// serve the configured default model: present and enabled, or absent with no
// default configured, and bounded with a loud expiry line that never rejects.

type ModelRef = { readonly providerID: string; readonly modelID: string }

type PipelineObservation = {
  ran: boolean
  readyAtRun: boolean
  defaultAtRun: ModelRef | undefined
  toolsAtRun: readonly string[]
}

function freshObservation(): PipelineObservation {
  return { ran: false, readyAtRun: false, defaultAtRun: undefined, toolsAtRun: [] }
}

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

// One readiness poll round: advance one poll interval, then drain the
// microtasks the poll loop continues on, so exactly one poll completes per
// call and the next poll timer is scheduled.
async function pollTick(manual: ReturnType<typeof createManualClock>): Promise<void> {
  manual.advance(250)
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

async function readModelRegistry(ctx: FakeV2Context): Promise<{ requested: ModelRef | undefined; ready: boolean }> {
  let requested: ModelRef | undefined
  let ready = false
  // The probe read releases its registration (the fake keeps a captured
  // transform until dispose), so only the code under test can leave one behind.
  let registration: FakeRegistration | undefined
  try {
    registration = await ctx.model.transform((editor) => {
      requested = editor.default.get()
      ready = requested !== undefined && editor.get(requested.providerID, requested.modelID)?.enabled === true
    })
  } finally {
    await registration?.dispose()
  }
  return { requested, ready }
}

async function configureDefaultModel(ctx: FakeV2Context, providerID: string, modelID: string): Promise<void> {
  await ctx.model.transform((editor) => {
    editor.default.set(providerID, modelID)
  })
}

async function materializeModel(
  ctx: FakeV2Context,
  providerID: string,
  modelID: string,
  enabled = true,
): Promise<void> {
  await ctx.provider.transform((editor) => {
    editor.add({ info: buildProviderMirror(providerID, {}), models: [buildModelMirror(providerID, modelID, {})] })
  })
  if (enabled) return
  await ctx.model.transform((editor) => {
    editor.update(providerID, modelID, (model) => {
      model.enabled = false
    })
  })
}

// Wraps the real engine's chat.message handler so the test can observe the
// model registry and the tool registry the request pipeline actually saw
// when it ran.
function realEngineWithPipelineProbe(
  ctx: FakeV2Context,
  observed: PipelineObservation,
): NonNullable<V2RuntimeDeps["engineFactory"]> {
  return (overrides) => {
    const module = createPluginModule(overrides)
    const server = module.server as unknown as V2EngineServer
    return {
      id: module.id,
      server: async (input, options) => {
        const hooks = await server(input, options)
        const base = hooks["chat.message"]
        return {
          ...hooks,
          ["chat.message"]: async (chatInput, output) => {
            const registry = await readModelRegistry(ctx)
            observed.readyAtRun = registry.ready
            observed.defaultAtRun = registry.requested
            observed.toolsAtRun = (await ctx.tool.list()).map((item) => item.id)
            observed.ran = true
            await base?.(chatInput, output)
          },
        }
      },
    }
  }
}

function captureConsoleWarn(): { readonly lines: readonly string[]; readonly restore: () => void } {
  const original = console.warn
  const lines: string[] = []
  console.warn = (...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "))
  }
  return { lines, restore: () => (console.warn = original) }
}

let bootCounter = 0

function fakeContext(): FakeV2Context {
  bootCounter += 1
  const directory = `/tmp/fake-v2-model-gate-${String(bootCounter)}`
  return createFakeV2Context({
    location: { directory, project: { id: `prj_model_gate_${String(bootCounter)}`, directory, canonical: directory } },
  })
}

async function bootedRuntime(
  ctx: FakeV2Context,
  clock: V2RuntimeClock,
  factory: NonNullable<V2RuntimeDeps["engineFactory"]>,
): Promise<Awaited<ReturnType<typeof startV2Runtime>>> {
  return startV2Runtime(ctx, { engineFactory: factory, sideEffects: createFakeV2SideEffects(), clock })
}

function admit(ctx: FakeV2Context, suffix: string): Promise<unknown> {
  return ctx.__fire("session", "prompt", {
    sessionID: `ses_model_${suffix}`,
    messageID: `msg_model_${suffix}`,
    prompt: { text: `Reply with exactly: OQA_MODEL_${suffix.toUpperCase()}` },
    delivery: "steer",
  })
}

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

describe("first-session model gate", () => {
  test("#given no configured default model #when the first admission runs #then the check does not delay it", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await ctx.session.create({ id: "ses_model_a" })
      await admit(ctx, "a")
      expect(observed.ran, "the pipeline ran without waiting on any model").toBe(true)
    } finally {
      await runtime.stop()
    }
  })

  test("#given a configured default absent from the registry #when it materializes three poll ticks later #then the first admission waits and the tool path is unchanged", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await ctx.session.create({ id: "ses_model_b" })
      const admitted = admit(ctx, "b")
      await pollTick(manual)
      await pollTick(manual)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits while the default is absent").toBe(false)
      await materializeModel(ctx, "openai", "gpt-fake")
      await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded after materialization").toBe(true)
      expect(observed.readyAtRun, "the registry served the default model at pipeline run").toBe(true)
      expect(observed.toolsAtRun, "the tool registry is intact at pipeline run").toContain("task")
    } finally {
      await runtime.stop()
    }
  })

  test("#given a configured default that never materializes #when the bound elapses #then the admission proceeds at the bound with the loud line and nothing rejects", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const warned = captureConsoleWarn()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await ctx.session.create({ id: "ses_model_c" })
      const admitted = admit(ctx, "c")
      for (let tick = 0; tick < 39; tick += 1) await pollTick(manual)
      expect(observed.ran, "the admission still waits before the bound").toBe(false)
      await pollTick(manual)
      await admitted
      warned.restore()
      expect(observed.ran, "the admission proceeded at the bound").toBe(true)
      const expiry = warned.lines.find((line) => line.includes("openai/gpt-fake"))
      expect(expiry, "one loud line names the model and the bound").toBeDefined()
      expect(expiry, "the loud line names the 10000ms bound").toContain("10000ms")
    } finally {
      warned.restore()
      await runtime.stop()
    }
  })

  test("#given the default present but disabled #when it is enabled later #then the admission waits until the enable", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await materializeModel(ctx, "openai", "gpt-fake", false)
      await ctx.session.create({ id: "ses_model_d" })
      const admitted = admit(ctx, "d")
      await pollTick(manual)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits while the default is disabled").toBe(false)
      await ctx.model.transform((editor) => {
        editor.update("openai", "gpt-fake", (model) => {
          model.enabled = true
        })
      })
      await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded after the enable").toBe(true)
      expect(observed.readyAtRun, "the registry served an enabled default at pipeline run").toBe(true)
    } finally {
      await runtime.stop()
    }
  })

  test("#given an admission that waits through poll ticks #when it settles #then no model transform registered by the gate stays captured", async () => {
    // The host keeps every transform captured and re-runs it on every rebuild
    // until dispose, and the registration wave leaves its own captured model
    // transforms behind, so the observable is the delta across the admission:
    // the gate must add and dispose, leaving no capture of its own.
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await ctx.session.create({ id: "ses_model_e" })
      const baseline = ctx.__transformCount("model")
      const admitted = admit(ctx, "e")
      await pollTick(manual)
      await pollTick(manual)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits while the default is absent").toBe(false)
      await materializeModel(ctx, "openai", "gpt-fake")
      await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded after materialization").toBe(true)
      expect(ctx.__transformCount("model"), "the waiting admission leaves no captured model transform").toBe(baseline)
    } finally {
      await runtime.stop()
    }
  })

  test("#given no configured default model #when the first admission returns immediately #then the gate leaves no captured model transform", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await ctx.session.create({ id: "ses_model_f" })
      const baseline = ctx.__transformCount("model")
      await admit(ctx, "f")
      expect(observed.ran, "the pipeline ran without waiting on any model").toBe(true)
      expect(ctx.__transformCount("model"), "the immediate admission leaves no captured model transform").toBe(baseline)
    } finally {
      await runtime.stop()
    }
  })
})
