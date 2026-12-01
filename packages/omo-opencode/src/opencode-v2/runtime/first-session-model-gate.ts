import type {
  V2ShimModelDefaultRef,
  V2ShimModelEditor,
  V2ShimModelInfo,
  V2ShimModelTransformRegistration,
} from "../client/shim-context"
import { registryPackageLabel, registryPairLabel } from "./first-session-registry-observer"
import type { V2RuntimeClock } from "./first-session-gate"

// The model half of the first-session settlement: inside the gate's churn
// window the admission holds until the host serves the configured default
// model. The host runner picks the session model, else the agent model, else
// resolver.fallback() (core/src/session/runner/model.ts:96-106 at v2.4.1),
// and that fallback returns models.default() only when hasPackage holds
// (core/src/model-resolver.ts:473,552-556). The runner reads the
// MATERIALIZED Model service, not the plugin's editor view:
// models.default() (core/src/model.ts:310-315) rebuilds from the registry
// through read(), where the package is resolved as package: model.package ??
// provider?.package (core/src/model.ts:212). The host's own answer for which
// model it will serve, ctx.model.default() on the promise SDK ModelDomain
// (GET /api/model/default), reads that same materialized value, and its
// model carries the resolved package. The editor view can LEAD the
// materialized value after a registry change (the push run of head
// 4e2f53ca5a: at the prompt the editor already held the packaged provider
// record, an editor-level readiness answer judged the default ready, and the
// runner still fell back to opencode/big-pickle), so the readiness poll asks
// the host: ready only when ctx.model.default() answers the configured pair
// with a non-empty package. The configured pair itself comes from one
// disposed ctx.model.transform read of editor.default.get(); the host keeps
// every transform captured until disposed, so the gate releases the
// registration as soon as the read completed. A ctx whose model domain lacks
// default never becomes ready and expires at the bound. Nothing configured
// returns at once; otherwise the gate polls, paced by the runtime clock at
// 250ms and bounded at 10s. At the bound one loud line names the configured
// pair, the last served pair (none when nothing was served), its package
// (none when missing) and the bound, then the admission proceeds exactly as
// the host would. This check never rejects an admission. A runtime stop
// during the wait is not signalled here; the wait ends at the bound at the
// latest.

export type FirstSessionModelGate = {
  /** Resolves when the host serves the configured default with a package, or at the bound. */
  readonly awaitReady: () => Promise<void>
  /** The configured pair the last readiness poll read; the registry timeline shares it. */
  readonly lastConfiguredRead: () => V2ShimModelDefaultRef | undefined
}

export type FirstSessionModelGateOptions = {
  readonly clock: V2RuntimeClock
  // The same ctx object the tool-marker check reads (V2RuntimePluginContext),
  // narrowed to the model editor transform and the host's served-default call.
  readonly ctx: {
    readonly model: {
      readonly transform: (callback: (editor: V2ShimModelEditor) => void) => Promise<V2ShimModelTransformRegistration>
      readonly default?: () => Promise<{ readonly data: V2ShimModelInfo | null }>
    }
  }
  readonly boundMs?: number
  readonly pollIntervalMs?: number
  readonly notify?: (line: string) => void
}

const DEFAULT_BOUND_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 250

type ServedDefault = {
  readonly providerID: string
  readonly modelID: string
  readonly package: string | undefined
}

type ReadinessObservation = {
  readonly requested: V2ShimModelDefaultRef | undefined
  readonly served: ServedDefault | undefined
  readonly ready: boolean
}

// hasPackage (core/src/model-resolver.ts:473): Boolean(model.package).
function isPackaged(info: { readonly package?: string } | undefined): boolean {
  return typeof info?.package === "string" && info.package.length > 0
}

// One readiness poll: the configured default through one disposed editor
// read, then the host's materialized served default. Ready when nothing is
// configured, or when the host answers the configured pair with a non-empty
// package: the first fallback branch of ModelResolver.fallback evaluated on
// the materialized state the runner reads.
async function readConfiguredDefaultReadiness(ctx: FirstSessionModelGateOptions["ctx"]): Promise<ReadinessObservation> {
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
  const data = (await ctx.model.default?.())?.data
  const served: ServedDefault | undefined =
    data === null || data === undefined
      ? undefined
      : {
          providerID: data.providerID,
          modelID: data.modelID,
          package: typeof data.package === "string" ? data.package : undefined,
        }
  const ready =
    served !== undefined &&
    served.providerID === requested.providerID &&
    served.modelID === requested.modelID &&
    isPackaged(served)
  return { requested, served, ready }
}

export function createFirstSessionModelGate(options: FirstSessionModelGateOptions): FirstSessionModelGate {
  const clock = options.clock
  const boundMs = options.boundMs ?? DEFAULT_BOUND_MS
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const notify = options.notify ?? ((line: string) => console.warn(line))
  let lastConfigured: V2ShimModelDefaultRef | undefined

  const waitOnce = (): Promise<void> =>
    new Promise((resolve) => {
      clock.setTimeout(resolve, pollIntervalMs)
    })

  return {
    lastConfiguredRead: () => lastConfigured,
    async awaitReady() {
      const startedAt = clock.now()
      let polls = 0
      const release = (
        reason: string,
        requested: V2ShimModelDefaultRef | undefined,
        served: ServedDefault | undefined,
      ) => {
        const configured = requested === undefined ? "none" : registryPairLabel(requested)
        const servedPair = served === undefined ? "none" : `${served.providerID}/${served.modelID}`
        const servedPackage = registryPackageLabel(served?.package)
        notify(
          `[opencode-v2] first-session model gate: released after ${String(clock.now() - startedAt)}ms ` +
            `reason=${reason} configured=${configured} served=${servedPair} package=${servedPackage} ` +
            `polls=${String(polls)}`,
        )
      }
      const deadline = startedAt + boundMs
      for (;;) {
        const { requested, served, ready } = await readConfiguredDefaultReadiness(options.ctx)
        polls += 1
        lastConfigured = requested
        if (requested === undefined) {
          release("nothing-configured", undefined, undefined)
          return
        }
        if (ready) {
          release("served", requested, served)
          return
        }
        if (clock.now() >= deadline) {
          const servedPair = served === undefined ? "none" : `${served.providerID}/${served.modelID}`
          const servedPackage =
            served === undefined || served.package === undefined || served.package.length === 0
              ? "none"
              : served.package
          notify(
            `[opencode-v2] first-session model gate: the configured default model ` +
              `${requested.providerID}/${requested.modelID} is not served by the host as the configured packaged default ` +
              `(last served ${servedPair} package=${servedPackage}) ` +
              `within the ${String(boundMs)}ms bound; proceeding with the host default model selection`,
          )
          release("bound", requested, served)
          return
        }
        await waitOnce()
      }
    },
  }
}
