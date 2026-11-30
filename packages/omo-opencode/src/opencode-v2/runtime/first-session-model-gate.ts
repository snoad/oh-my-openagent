import type {
  V2ShimModelDefaultRef,
  V2ShimModelEditor,
  V2ShimModelInfo,
  V2ShimModelTransformRegistration,
} from "../client/shim-context"
import type { V2RuntimeClock } from "./first-session-gate"

// The model half of the first-session settlement: inside the gate's churn
// window the admission holds until the host SERVES the configured default
// model. The editor view (one disposed ctx.model.transform read of
// editor.default.get()) only mirrors the plugin's contributions; while the
// host registry is still materializing, its own Model.default
// (core/src/model.ts:310-315 at v2.4.1) can serve another model even when
// the editor view already reports the configured pair enabled, so the
// readiness answer is the host's own: ctx.model.default() (the promise SDK
// ModelDomain default, GET /api/model/default). Nothing configured returns
// at once; otherwise the gate polls the host answer, paced by the runtime
// clock at 250ms and bounded at 10s, until the served provider/model pair
// equals the configured pair. A ctx whose model domain lacks default never
// becomes ready and expires at the bound. At the bound one loud line names
// the configured pair, the last served pair and the bound, then the
// admission proceeds exactly as the host would, because a misconfigured
// default must behave as the host behaves. This check never rejects an
// admission. A runtime stop during the wait is not signalled here; the wait
// ends at the bound at the latest.

export type FirstSessionModelGate = {
  /** Resolves when the host serves the configured default, or at the bound. */
  readonly awaitReady: () => Promise<void>
}

export type FirstSessionModelGateOptions = {
  readonly clock: V2RuntimeClock
  // The same ctx object the tool-marker check reads (V2RuntimePluginContext),
  // narrowed to the model editor transform and the host served-default call.
  readonly ctx: {
    readonly model: {
      readonly default?: () => Promise<{ readonly data: V2ShimModelInfo | null }>
      readonly transform: (callback: (editor: V2ShimModelEditor) => void) => Promise<V2ShimModelTransformRegistration>
    }
  }
  readonly boundMs?: number
  readonly pollIntervalMs?: number
  readonly notify?: (line: string) => void
}

const DEFAULT_BOUND_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 250

// One readiness poll: the configured default through one disposed editor
// read, then the host's own served answer. Ready only when the host serves
// the configured pair; a host without the default call stays not ready.
async function readServedDefaultReadiness(ctx: FirstSessionModelGateOptions["ctx"]): Promise<{
  requested: V2ShimModelDefaultRef | undefined
  served: V2ShimModelInfo | undefined
  ready: boolean
}> {
  let requested: V2ShimModelDefaultRef | undefined
  let registration: V2ShimModelTransformRegistration | undefined
  try {
    registration = await ctx.model.transform((editor) => {
      requested = editor.default.get()
    })
  } finally {
    // One-shot probe read: the host keeps every transform captured and re-runs
    // it on every registry rebuild until disposed, so the gate releases the
    // registration as soon as this read completed, also when the read failed.
    await registration?.dispose()
  }
  if (requested === undefined) return { requested, served: undefined, ready: true }
  const served = (await ctx.model.default?.())?.data ?? undefined
  const ready =
    served !== undefined && served.providerID === requested.providerID && served.modelID === requested.modelID
  return { requested, served, ready }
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
        const { requested, served, ready } = await readServedDefaultReadiness(options.ctx)
        if (requested === undefined || ready) return
        if (clock.now() >= deadline) {
          const servedRef = served === undefined ? "none" : `${served.providerID}/${served.modelID}`
          notify(
            `[opencode-v2] first-session model gate: the host is not serving the configured ` +
              `default model ${requested.providerID}/${requested.modelID} (last served ${servedRef}) ` +
              `within the ${String(boundMs)}ms bound; proceeding with the host default model selection`,
          )
          return
        }
        await waitOnce()
      }
    },
  }
}
