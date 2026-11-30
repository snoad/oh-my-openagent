import type { V2ShimModelDefaultRef, V2ShimModelEditor, V2ShimModelTransformRegistration } from "../client/shim-context"
import type { V2RuntimeClock } from "./first-session-gate"

// The model half of the first-session settlement: inside the gate's churn
// window the admission holds until the host runner's own model rule can
// serve the configured default model. The host runner picks the session
// model, else the agent model, else resolver.fallback()
// (core/src/session/runner/model.ts:96-106 at v2.4.1). That fallback returns
// models.default() only when hasPackage holds (Boolean(model.package),
// core/src/model-resolver.ts:473,552-556), and models.default()
// (core/src/model.ts:310-315) answers the configured default whenever the
// registry holds it enabled; it never looks at package, and package is an
// OPTIONAL field of Model.Info (packages/schema/src/model.ts:140). The
// served package is resolved at materialization time as
// package: model.package ?? provider?.package
// (core/src/model.ts:212) from the provider record the models.dev plugin's
// provider transform adds (core/src/plugin/models-dev.ts:69-76); the
// editor's model entry keeps its own package field only, so a config-defined
// model without an explicit package reads package=none in the editor view
// forever while the materialized service answer still carries the provider
// package. So on a cold host the configured default can be present and
// enabled with no package yet, the runner then falls to the first packaged
// text model, and the readiness answer mirrors the fallback rule at the
// editor level: the configured pair enabled AND packaged, where packaged is
// the model's own package or, absent it, the provider record's package -
// read through one disposed ctx.model.transform of editor.default.get() +
// editor.get(providerID, modelID) + editor.provider.get(providerID).
// Nothing configured returns at once; otherwise the gate polls, paced by
// the runtime clock at 250ms and bounded at 10s. At the bound one loud line
// names the configured pair, what was observed and the bound, then the
// admission proceeds exactly as the host would. This check never rejects an
// admission. A runtime stop during the wait is not signalled here; the wait
// ends at the bound at the latest.

export type FirstSessionModelGate = {
  /** Resolves when the configured default is enabled and packaged, or at the bound. */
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

type ReadinessObservation = {
  readonly requested: V2ShimModelDefaultRef | undefined
  readonly enabled: boolean
  readonly packageValue: string | undefined
  readonly ready: boolean
}

// hasPackage (core/src/model-resolver.ts:473): Boolean(model.package).
function isPackaged(info: { readonly package?: string } | undefined): boolean {
  return typeof info?.package === "string" && info.package.length > 0
}

// One readiness poll: the configured default, its registry info and the
// provider record through one disposed editor read. Ready when nothing is
// configured, or when the configured pair is enabled AND packaged: the two
// conditions under which ModelResolver.fallback returns models.default().
// Packaged mirrors the materialized package
// (package: model.package ?? provider?.package, core/src/model.ts:212).
async function readConfiguredDefaultReadiness(ctx: FirstSessionModelGateOptions["ctx"]): Promise<ReadinessObservation> {
  let requested: V2ShimModelDefaultRef | undefined
  let enabled = false
  let packageValue: string | undefined
  let registration: V2ShimModelTransformRegistration | undefined
  try {
    registration = await ctx.model.transform((editor) => {
      requested = editor.default.get()
      const info = requested === undefined ? undefined : editor.get(requested.providerID, requested.modelID)
      enabled = info?.enabled === true
      if (isPackaged(info)) {
        packageValue = info?.package
        return
      }
      const record = requested === undefined ? undefined : editor.provider.get(requested.providerID)
      if (isPackaged(record?.provider)) packageValue = record?.provider?.package
    })
  } finally {
    // One-shot probe read: the host keeps every transform captured and re-runs
    // it on every registry rebuild until disposed, so the gate releases the
    // registration as soon as this read completed, also when the read failed.
    await registration?.dispose()
  }
  const ready = requested === undefined || (enabled && packageValue !== undefined)
  return { requested, enabled, packageValue, ready }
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
        const { requested, enabled, packageValue, ready } = await readConfiguredDefaultReadiness(options.ctx)
        if (requested === undefined || ready) return
        if (clock.now() >= deadline) {
          notify(
            `[opencode-v2] first-session model gate: the configured default model ` +
              `${requested.providerID}/${requested.modelID} is not enabled and packaged for the host runner ` +
              `(enabled=${enabled ? "true" : "false"} package=${packageValue ?? "none"}) ` +
              `within the ${String(boundMs)}ms bound; proceeding with the host default model selection`,
          )
          return
        }
        await waitOnce()
      }
    },
  }
}
