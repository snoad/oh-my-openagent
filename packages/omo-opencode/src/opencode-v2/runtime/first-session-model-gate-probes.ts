import { buildModelMirror, buildProviderMirror } from "../registration/provider-model-contributions"
import { createFakeV2Context, type FakeV2Context } from "../parity/fake-v2-context"
import { createFakeV2SideEffects } from "../parity/fake-v2-side-effects"
import type { FakeRegistration } from "../parity/fake-v2-registry"
import type { V2RuntimeClock } from "./first-session-gate"
import { startV2Runtime, type V2EngineHooks, type V2EngineServer, type V2RuntimeDeps } from "./start-v2-runtime"
import { createPluginModule } from "../../testing/create-plugin-module"

// Shared infrastructure of the first-session model gate suite: the
// hand-advanced clock, the registry readers and landers, the real-engine
// pipeline probe and the fake runtime boot. The pipeline probe records the
// configured default, the model the host would serve (ctx.model.default(),
// the materialized answer with its resolved package) and the tool registry
// the request pipeline saw when it ran.

export type ModelRef = { readonly providerID: string; readonly modelID: string }

export type ServedModel = {
  readonly providerID: string
  readonly modelID: string
  readonly package: string | undefined
}

export type PipelineObservation = {
  ran: boolean
  configuredAtRun: ModelRef | undefined
  servedAtRun: ServedModel | undefined
  toolsAtRun: readonly string[]
}

export function freshObservation(): PipelineObservation {
  return { ran: false, configuredAtRun: undefined, servedAtRun: undefined, toolsAtRun: [] }
}

// A hand-advanced clock: no real waiting, the bounds are exercised by moving
// the clock past them.
export function createManualClock(start = 0): {
  readonly clock: V2RuntimeClock
  readonly advance: (ms: number) => void
} {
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
export async function pollTick(manual: ReturnType<typeof createManualClock>): Promise<void> {
  manual.advance(250)
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

export async function configureDefaultModel(ctx: FakeV2Context, providerID: string, modelID: string): Promise<void> {
  const registration = await ctx.model.transform((editor) => {
    editor.default.set(providerID, modelID)
  })
  await registration.dispose()
}

export async function materializeModel(
  ctx: FakeV2Context,
  providerID: string,
  modelID: string,
  enabled = true,
): Promise<void> {
  await ctx.provider.transform((editor) => {
    editor.add({ info: buildProviderMirror(providerID, {}), models: [buildModelMirror(providerID, modelID, {})] })
  })
  if (enabled) return
  const registration = await ctx.model.transform((editor) => {
    editor.update(providerID, modelID, (model) => {
      model.enabled = false
    })
  })
  await registration.dispose()
}

// The catalog landing: the models.dev provider transform brings the provider
// record with its package, which the host materialization resolves onto the
// served model (package: model.package ?? provider?.package).
export async function landProviderPackage(ctx: FakeV2Context, providerID: string, pkg: string): Promise<void> {
  const registration = await ctx.provider.transform((editor) => {
    editor.update(providerID, (provider) => {
      provider.package = pkg
    })
  })
  await registration.dispose()
}

// Wraps the real engine's chat.message handler so the test can observe the
// configured default, the materialized model the host would serve and the
// tool registry the request pipeline actually saw when it ran.
export function realEngineWithPipelineProbe(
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
            // The probe read releases its registration (the fake keeps a
            // captured transform until dispose), so only the code under test
            // can leave one behind.
            let configured: ModelRef | undefined
            let registration: FakeRegistration | undefined
            try {
              registration = await ctx.model.transform((editor) => {
                configured = editor.default.get()
              })
            } finally {
              await registration?.dispose()
            }
            observed.configuredAtRun = configured
            const served = (await ctx.model.default()).data
            observed.servedAtRun =
              served === null
                ? undefined
                : {
                    providerID: served.providerID,
                    modelID: served.modelID,
                    package: typeof served.package === "string" ? served.package : undefined,
                  }
            observed.toolsAtRun = (await ctx.tool.list()).map((item) => item.id)
            observed.ran = true
            await base?.(chatInput, output)
          },
        }
      },
    }
  }
}

export function captureConsoleWarn(): { readonly lines: readonly string[]; readonly restore: () => void } {
  const original = console.warn
  const lines: string[] = []
  console.warn = (...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "))
  }
  return { lines, restore: () => (console.warn = original) }
}

let bootCounter = 0

export function fakeContext(): FakeV2Context {
  bootCounter += 1
  const directory = `/tmp/fake-v2-model-gate-${String(bootCounter)}`
  return createFakeV2Context({
    location: { directory, project: { id: `prj_model_gate_${String(bootCounter)}`, directory, canonical: directory } },
  })
}

export async function bootedRuntime(
  ctx: FakeV2Context,
  clock: V2RuntimeClock,
  factory: NonNullable<V2RuntimeDeps["engineFactory"]>,
): Promise<Awaited<ReturnType<typeof startV2Runtime>>> {
  return startV2Runtime(ctx, { engineFactory: factory, sideEffects: createFakeV2SideEffects(), clock })
}

export function admit(ctx: FakeV2Context, suffix: string): Promise<unknown> {
  return ctx.__fire("session", "prompt", {
    sessionID: `ses_model_${suffix}`,
    messageID: `msg_model_${suffix}`,
    prompt: { text: `Reply with exactly: OQA_MODEL_${suffix.toUpperCase()}` },
    delivery: "steer",
  })
}
