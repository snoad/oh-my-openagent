import type { V2EngineHooks } from "./start-v2-runtime"
import type { FirstSessionGate } from "./first-session-gate"
import type { FirstSessionChurnTracker } from "./first-session-churn-tracker"
import type { FirstSessionModelGate } from "./first-session-model-gate"
import { activeV2Runtimes, releaseV2ProcessDep, type V2RuntimeTracker } from "./v2-runtime-deps"
import type { PlanSource } from "../registration/plan-source"

// stopV2Runtime (plan task 13): the cleanup half of the OpenCode 2 runtime.
// Aborts the runtime subscriptions, releases the process-wide dependencies
// this runtime acquired, awaits the engine's own dispose (whose wrapped
// shared handles close only at the final release), and clears the
// active-runtime entry. Safe to call twice: the first call runs everything,
// the second is a no-op, so dispose runs exactly once.

export type V2Runtime = {
  readonly directory: string
  readonly engine: V2EngineHooks
  readonly tracker: V2RuntimeTracker
  readonly abort: AbortController
  // The event subscriptions the adapters registered; stop() awaits each one
  // so their per-subscription cleanup (the L-11/L-24 stats line) runs on
  // runtime stop, not only when a host invokes the plugin cleanup. Optional:
  // the parity row harnesses hand-build runtime records without it.
  readonly subscriptions?: Array<{ readonly stop: () => Promise<void> }>
  // The task-23 registration plan source; tasks 24 to 28 read getPlan() and
  // the snapshot through it. Assigned by the plan-source adapter after the
  // runtime record is built; optional for the hand-built row harnesses.
  planSource?: PlanSource
  // The first-session settlement gate; assigned by startV2Runtime before the
  // adapter chain runs. The hand-built row harnesses omit it.
  firstSessionGate?: FirstSessionGate
  // The model half of the settlement (the configured-default readiness wait
  // the prompt adapter runs inside the gate's churn window); assigned by
  // startV2Runtime beside the gate. The hand-built row harnesses omit it.
  firstSessionModelGate?: FirstSessionModelGate
  // The replay/registry churn timestamps the model gate's quiet rule reads;
  // assigned by startV2Runtime beside the gate. The hand-built row harnesses
  // omit it.
  firstSessionChurnTracker?: FirstSessionChurnTracker
  readonly stop: () => Promise<void>
  stopped: boolean
}

export async function stopV2Runtime(runtime: V2Runtime): Promise<void> {
  if (runtime.stopped) return
  runtime.stopped = true
  if (activeV2Runtimes.get(runtime.directory) === runtime) {
    activeV2Runtimes.delete(runtime.directory)
  }
  runtime.abort.abort()
  runtime.firstSessionGate?.dispose()
  for (const subscription of runtime.subscriptions ?? []) {
    await subscription.stop()
  }
  for (const name of runtime.tracker.releasedDeps) {
    await releaseV2ProcessDep(name)
  }
  await runtime.engine.dispose?.()
  for (const handle of runtime.tracker.sharedHandles) {
    await handle.release()
  }
}
