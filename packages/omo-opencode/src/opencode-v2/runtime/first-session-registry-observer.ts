import type { V2ShimModelDefaultRef, V2ShimModelInfo } from "../client/shim-context"
import {
  subscribeV2RawEvents,
  type V2EventSubscription,
  type V2EventSubscriptionContext,
} from "../events/subscribe-v2-events"
import type { V2RuntimeClock, FirstSessionGate } from "./first-session-gate"
import type { FirstSessionChurnTracker } from "./first-session-churn-tracker"
import type { V2Runtime } from "./stop-v2-runtime"
import type { V2RuntimePluginContext } from "./start-v2-runtime"

// Registry timeline observer (round-6 instrumentation, log only): one line
// per observed provider or model registry change while the first-session
// gate's post-setup churn window is open, so the parity log shows the
// registry state at the runner's resolve instant. Safety: the observer
// registers NO editor transform (a transform registration can itself
// re-materialize the registry) and never runs on a timer. It subscribes to
// the host's provider.updated / model.updated events and reads only
// read-only domain calls (ctx.model.list(), ctx.provider.list(),
// ctx.model.default()); the configured pair comes from the value the model
// gate already read through its own disposed probe, not from a new
// transform. modelPackage is the materialized package the model list
// exposes (package: model.package ?? provider?.package, core/src/model.ts:212).
// The volume cap bounds the lines per location per run; outside the churn
// window nothing logs at all.

const REGISTRY_OBSERVER_EVENT_TYPES = ["provider.updated", "model.updated"] as const

const TIMELINE_LINE_CAP = 60

export function registryPairLabel(ref: { readonly providerID: string; readonly modelID: string } | undefined): string {
  return ref === undefined ? "none" : `${ref.providerID}/${ref.modelID}`
}

export function registryPackageLabel(pkg: string | undefined): string {
  return pkg === undefined || pkg.length === 0 ? "none" : pkg
}

export type FirstSessionRegistryObserverOptions = {
  readonly clock: V2RuntimeClock
  readonly ctx: FirstSessionRegistryObserverContext
  readonly gate: {
    readonly withinChurnWindow: () => boolean
    readonly completedAtMs: () => number | undefined
  }
  readonly modelGate: { readonly lastConfiguredRead: () => V2ShimModelDefaultRef | undefined } | undefined
  // Records every observed provider/model event on the quiet rule's clock,
  // independent of the log window and the line cap below.
  readonly churn?: FirstSessionChurnTracker
  readonly signal?: AbortSignal
  readonly notify?: (line: string) => void
}

export type FirstSessionRegistryObserver = {
  readonly subscription: V2EventSubscription
}

export type FirstSessionRegistryObserverContext = Pick<V2EventSubscriptionContext, "event"> & {
  readonly model: {
    readonly list: () => Promise<{ readonly data: ReadonlyArray<V2ShimModelInfo> }>
    readonly default?: () => Promise<{ readonly data: V2ShimModelInfo | null }>
  }
  readonly provider: {
    readonly list: () => Promise<{ readonly data: ReadonlyArray<{ readonly id: string; readonly package?: string }> }>
  }
}

function enabledLabel(enabled: boolean | undefined): string {
  if (enabled === true) return "true"
  return enabled === false ? "false" : "na"
}

export function createFirstSessionRegistryObserver(
  options: FirstSessionRegistryObserverOptions,
): FirstSessionRegistryObserver {
  const notify = options.notify ?? ((line: string) => console.warn(line))
  let emitted = 0
  const listener = {
    types: [...REGISTRY_OBSERVER_EVENT_TYPES],
    onEvent: async (): Promise<void> => {
      options.churn?.markRegistryEvent()
      if (!options.gate.withinChurnWindow()) return
      if (emitted >= TIMELINE_LINE_CAP) return
      const completedAt = options.gate.completedAtMs()
      if (completedAt === undefined) return
      const configured = options.modelGate?.lastConfiguredRead()
      const models = (await options.ctx.model.list()).data
      const entry =
        configured === undefined
          ? undefined
          : models.find((model) => model.providerID === configured.providerID && model.modelID === configured.modelID)
      const provider =
        configured === undefined
          ? undefined
          : (await options.ctx.provider.list()).data.find((record) => record.id === configured.providerID)
      const served = (await options.ctx.model.default?.())?.data
      emitted += 1
      notify(
        `[opencode-v2] first-session registry: +${String(options.clock.now() - completedAt)}ms ` +
          `configured=${registryPairLabel(configured)} present=${entry === undefined ? "false" : "true"} ` +
          `enabled=${enabledLabel(entry?.enabled)} modelPackage=${registryPackageLabel(entry?.package)} ` +
          `providerPackage=${registryPackageLabel(provider?.package)} ` +
          `servedDefault=${registryPairLabel(served ?? undefined)} ` +
          `servedPackage=${registryPackageLabel(served?.package)}`,
      )
    },
  }
  const subscription = subscribeV2RawEvents(options.ctx, [listener], { signal: options.signal })
  return { subscription }
}

// The start-v2-runtime wiring lives here so the boot file stays inside the
// 200-line FILE-SIZE boundary. The event domain is present on the real host
// ctx and the fake ctx but not on the static shim slice, hence the one
// structural narrowing at this boundary (the events adapter does the same).
export function wireFirstSessionRegistryObserver(input: {
  readonly clock: V2RuntimeClock
  readonly ctx: V2RuntimePluginContext
  readonly gate: Pick<FirstSessionGate, "withinChurnWindow" | "completedAtMs">
  readonly churn?: FirstSessionChurnTracker
  readonly runtime: Pick<V2Runtime, "firstSessionModelGate" | "subscriptions" | "abort">
}): void {
  const observer = createFirstSessionRegistryObserver({
    clock: input.clock,
    ctx: input.ctx as V2RuntimePluginContext & FirstSessionRegistryObserverContext,
    gate: input.gate,
    modelGate: input.runtime.firstSessionModelGate,
    churn: input.churn,
    signal: input.runtime.abort.signal,
  })
  input.runtime.subscriptions?.push(observer.subscription)
}
