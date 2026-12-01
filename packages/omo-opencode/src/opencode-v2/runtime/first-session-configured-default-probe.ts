import type { V2ShimModelDefaultRef, V2ShimModelEditor, V2ShimModelTransformRegistration } from "../client/shim-context"
import type { FirstSessionChurnTracker } from "./first-session-churn-tracker"

// The admission's one configured-default read: a registered editor transform
// that captures editor.default.get() and is disposed immediately, also on
// failure (the host re-runs every captured transform on every registry
// rebuild). The host publishes model.updated on every transform registration
// and disposal (model.ts notify dedupes by object identity), so a per-poll
// transform would reset the quiet clock the gate waits on; this probe runs
// once and the later polls call ctx.model.default() only, which never
// notifies. When the caller marks the probe exempt, the registry churn marks
// pause around the register-to-dispose span, so the probe's own two events
// stop counting as churn; the caller decides that from the quiet rule's own
// signals before the probe runs, because it is safe only when the registry
// already went through churn and has been quiet for the full window (a storm
// that recent cannot still be coming).

type ProbeCtx = {
  readonly model: {
    readonly transform: (callback: (editor: V2ShimModelEditor) => void) => Promise<V2ShimModelTransformRegistration>
  }
}

type ProbeChurn = Partial<Pick<FirstSessionChurnTracker, "pauseRegistryMarks" | "resumeRegistryMarks">>

export async function probeConfiguredDefault(
  ctx: ProbeCtx,
  churn: ProbeChurn,
  exempt: boolean,
): Promise<V2ShimModelDefaultRef | undefined> {
  let requested: V2ShimModelDefaultRef | undefined
  let registration: V2ShimModelTransformRegistration | undefined
  try {
    if (exempt) churn.pauseRegistryMarks?.()
    try {
      registration = await ctx.model.transform((editor) => {
        requested = editor.default.get()
      })
    } finally {
      await registration?.dispose()
    }
  } finally {
    if (exempt) churn.resumeRegistryMarks?.()
  }
  return requested
}
