import type { V2ShimModelDefaultRef, V2ShimModelEditor, V2ShimModelTransformRegistration } from "../client/shim-context"
import type { V2RuntimeClock } from "./first-session-gate"

// The model half of the first-session settlement (the second variant of the
// CI first-session race, parity run 46477285238): on a cold runner the host
// model registry materializes the configured default model AFTER the
// location's first prompt, and the host's own Model.default
// (core/src/model.ts:310-315) then serves the first available text model
// instead of the configured one. Inside the gate's churn window - the same
// window the tool-marker check runs in - the admission waits while the
// configured default model is not served by the registry, paced by the
// runtime clock. The wait is bounded by a dedicated bound: at expiry one
// loud line names the provider, the model and the bound, and the admission
// proceeds exactly as the host would, because a misconfigured default must
// behave as the host behaves. This check never rejects an admission. A
// runtime stop during the wait is not signalled here; the wait ends at the
// bound at the latest.

export type FirstSessionModelGate = {
  /** Resolves when the registry serves the configured default, or at the bound. */
  readonly awaitReady: () => Promise<void>
}

export type FirstSessionModelGateOptions = {
  readonly clock: V2RuntimeClock
  // The same ctx object the tool-marker check reads (V2RuntimePluginContext),
  // narrowed to the model editor transform.
  readonly ctx: {
    readonly model: {
      readonly transform: (callback: (editor: V2ShimModelEditor) => void) => Promise<V2ShimModelTransformRegistration>
    }
  }
  readonly boundMs?: number
  readonly pollIntervalMs?: number
  readonly notify?: (line: string) => void
}

const DEFAULT_BOUND_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 250

// The host's own rule (Model.default): no configured default is immediately
// ready; a configured one is ready only when the registry serves it enabled.
async function readDefaultModelReadiness(ctx: FirstSessionModelGateOptions["ctx"]): Promise<{
  requested: V2ShimModelDefaultRef | undefined
  ready: boolean
}> {
  let requested: V2ShimModelDefaultRef | undefined
  let ready = false
  let registration: V2ShimModelTransformRegistration | undefined
  try {
    registration = await ctx.model.transform((editor) => {
      requested = editor.default.get()
      ready = requested !== undefined && editor.get(requested.providerID, requested.modelID)?.enabled === true
    })
  } finally {
    // One-shot probe read: the host keeps every transform captured and re-runs
    // it on every registry rebuild until disposed, so the gate releases the
    // registration as soon as this read completed, also when the read failed.
    await registration?.dispose()
  }
  return { requested, ready }
}

export function createFirstSessionModelGate(options: FirstSessionModelGateOptions): FirstSessionModelGate {
  const clock = options.clock
  const boundMs = options.boundMs ?? DEFAULT_BOUND_MS
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const notify = options.notify ?? ((line: string) => console.warn(line))

  const waitOnce = (): Promise<void> =>
    new Promise((resolve) => {
      clock.setTimeout(resolve, pollIntervalMs)
    })

  return {
    async awaitReady() {
      const deadline = clock.now() + boundMs
      for (;;) {
        const { requested, ready } = await readDefaultModelReadiness(options.ctx)
        if (ready || requested === undefined) return
        if (clock.now() >= deadline) {
          notify(
            `[opencode-v2] first-session model gate: the configured default model ` +
              `${requested.providerID}/${requested.modelID} is not served by the host model registry ` +
              `within the ${String(boundMs)}ms bound; proceeding with the host default model selection`,
          )
          return
        }
        await waitOnce()
      }
    },
  }
}
