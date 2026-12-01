import type {
  V2ShimModelDefaultRef,
  V2ShimModelEditor,
  V2ShimModelInfo,
  V2ShimModelTransformRegistration,
} from "../client/shim-context"
import { registryPackageLabel, registryPairLabel } from "./first-session-registry-observer"
import type { V2RuntimeClock } from "./first-session-gate"
import { latestChurnSignalAtMs, type FirstSessionChurnTracker } from "./first-session-churn-tracker"
import { probeConfiguredDefault } from "./first-session-configured-default-probe"

// The model half of the first-session settlement: inside the gate's churn
// window the admission holds until the host serves the configured default
// model. The host runner picks the session model, else the agent model, else
// resolver.fallback() (core/src/session/runner/model.ts:96-106 at v2.4.1),
// and that fallback returns models.default() only when hasPackage holds
// (core/src/model-resolver.ts:473,552-556), reading the MATERIALIZED Model
// service the runner reads, not the plugin's editor view, which can LEAD the
// materialized value after a registry change (head 4e2f53ca5a). So the
// poll asks the host: ctx.model.default() answers the same materialized
// value with the resolved package, ready only when it answers the configured
// pair with a non-empty package; a ctx without the default domain expires at
// the bound; nothing configured returns at once. The gate polls at 250ms
// bounded at 10s. Readiness alone is not enough (the round-7 CI race: the
// gate released on a correct observation and the runner read inside a host
// config replay 20 ms later, where the configured default had no package),
// so the release also requires the registry quiet for QUIET_MS per the churn
// tracker: no replay start (a plugin config hook run) and no provider or
// model.updated event in the last QUIET_MS; never observed counts as quiet. QUIET_MS exceeds every within-storm replay gap observed (676 ms)
// and stays below every after-storm gap (3.3 s at least). The configured
// pair is probed through a disposed editor transform ONCE per admission: the
// host publishes model.updated on every transform registration and disposal
// (model.ts notify dedupes by object identity), so a per-poll transform
// would reset the quiet clock the gate waits on. The probe mode is decided
// from the quiet rule's own signals before the probe: when churn was already
// observed and the registry has been quiet for the full window, the probe
// runs exempt and its register-to-dispose span pauses the registry marks, so
// the probe pair cannot reset the clock it would otherwise hold the
// admission on; while a storm is recent, or before any signal was observed
// (the prompt may land before its own location's first replay), the probe
// keeps counting, because that pair is what holds the admission until the
// storm is visible. At the bound one loud line
// proceeds the admission as the host would, and the check never rejects.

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
  // The replay/registry churn timestamps the quiet rule reads; the pause and
  // resume pair brackets the probe's register-to-dispose span in exempt mode
  // (optional so gate fakes that only read the timestamps keep compiling).
  readonly churn: Pick<FirstSessionChurnTracker, "lastReplayStartedAtMs" | "lastRegistryEventAtMs"> &
    Partial<Pick<FirstSessionChurnTracker, "pauseRegistryMarks" | "resumeRegistryMarks">>
  readonly boundMs?: number
  readonly pollIntervalMs?: number
  readonly notify?: (line: string) => void
}

const DEFAULT_BOUND_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 250
// The quiet window after the latest replay start or registry event.
const QUIET_MS = 2000

type ServedDefault = {
  readonly providerID: string
  readonly modelID: string
  readonly package: string | undefined
}

function isReady(requested: V2ShimModelDefaultRef | undefined, served: ServedDefault | undefined): boolean {
  return (
    requested !== undefined &&
    served !== undefined &&
    served.providerID === requested.providerID &&
    served.modelID === requested.modelID &&
    isPackaged(served)
  )
}

// hasPackage (core/src/model-resolver.ts:473): Boolean(model.package).
function isPackaged(info: { readonly package?: string } | undefined): boolean {
  return typeof info?.package === "string" && info.package.length > 0
}

// The host's materialized served default; a read-only domain call.
async function readServedDefault(ctx: FirstSessionModelGateOptions["ctx"]): Promise<ServedDefault | undefined> {
  const data = (await ctx.model.default?.())?.data
  if (data === null || data === undefined) return undefined
  return {
    providerID: data.providerID,
    modelID: data.modelID,
    package: typeof data.package === "string" ? data.package : undefined,
  }
}

export function createFirstSessionModelGate(options: FirstSessionModelGateOptions): FirstSessionModelGate {
  const clock = options.clock
  const churn = options.churn
  const boundMs = options.boundMs ?? DEFAULT_BOUND_MS
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const notify = options.notify ?? ((line: string) => console.warn(line))
  let lastConfigured: V2ShimModelDefaultRef | undefined

  const waitOnce = (): Promise<void> =>
    new Promise((resolve) => {
      clock.setTimeout(resolve, pollIntervalMs)
    })

  // quiet=<ms> since the latest signal; never observed counts as quiet.
  const quietAgeMs = (): number | undefined => {
    const last = latestChurnSignalAtMs(churn)
    return last === undefined ? undefined : clock.now() - last
  }
  const ageLabel = (ms: number | undefined): string => (ms === undefined ? "never" : String(ms))

  return {
    lastConfiguredRead: () => lastConfigured,
    async awaitReady() {
      const startedAt = clock.now()
      let polls = 0
      // The probe mode is decided BEFORE the probe, from the quiet rule's own
      // signals: exempt only when churn was already observed and the registry
      // has been quiet for the full window.
      const quietBefore = quietAgeMs()
      const probeExempt = quietBefore !== undefined && quietBefore >= QUIET_MS
      const probeLabel = probeExempt ? "exempt" : "counted"
      const release = (
        reason: string,
        requested: V2ShimModelDefaultRef | undefined,
        served: ServedDefault | undefined,
        quiet: number | undefined,
      ) => {
        const configured = requested === undefined ? "none" : registryPairLabel(requested)
        const servedPair = served === undefined ? "none" : `${served.providerID}/${served.modelID}`
        const servedPackage = registryPackageLabel(served?.package)
        notify(
          `[opencode-v2] first-session model gate: released after ${String(clock.now() - startedAt)}ms ` +
            `reason=${reason} configured=${configured} served=${servedPair} package=${servedPackage} ` +
            `polls=${String(polls)} quiet=${ageLabel(quiet)} probe=${probeLabel}`,
        )
      }
      const deadline = startedAt + boundMs
      // The configured pair is probed once per admission; every later poll
      // only calls ctx.model.default(), so the gate's own polling cannot
      // publish model.updated and reset the quiet clock it waits on.
      const requested = await probeConfiguredDefault(options.ctx, churn, probeExempt)
      for (;;) {
        polls += 1
        lastConfigured = requested
        if (requested === undefined) {
          release("nothing-configured", undefined, undefined, quietAgeMs())
          return
        }
        const served = await readServedDefault(options.ctx)
        if (isReady(requested, served)) {
          const quiet = quietAgeMs()
          if (quiet === undefined || quiet >= QUIET_MS) {
            release("served", requested, served, quiet)
            return
          }
        }
        if (clock.now() >= deadline) {
          const servedPair = served === undefined ? "none" : `${served.providerID}/${served.modelID}`
          const servedPackage =
            served === undefined || served.package === undefined || served.package.length === 0
              ? "none"
              : served.package
          const replay = churn.lastReplayStartedAtMs()
          const replayAgo = replay === undefined ? undefined : clock.now() - replay
          notify(
            `[opencode-v2] first-session model gate: the configured default model ` +
              `${requested.providerID}/${requested.modelID} is not served by the host as the configured packaged default ` +
              `(last served ${servedPair} package=${servedPackage}) ` +
              `within the ${String(boundMs)}ms bound; proceeding with the host default model selection ` +
              `quiet=${ageLabel(quietAgeMs())} lastReplayAgo=${ageLabel(replayAgo)}`,
          )
          release("bound", requested, served, quietAgeMs())
          return
        }
        await waitOnce()
      }
    },
  }
}
