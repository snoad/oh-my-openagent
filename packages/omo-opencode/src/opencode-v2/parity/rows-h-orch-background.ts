import { defineGroup, type IsRow, type ParityRow } from "./rows"
import { checkAbortWithTimeoutBound, checkBackgroundSpawn, checkBackgroundTools } from "./rows-h-orch-background-checks"
import { checkReloadDrainsBackgroundManager } from "./rows-h-orch-background-reload-checks"
import {
  checkBackgroundAbortCancels,
  checkBackgroundWakeDedupe,
  checkInspectorSeesToolState,
} from "./rows-h-orch-background-manager-checks"

// Wave-4 H-ORCH background rows (plan task 31): background tasks and the
// parent wake run over the OpenCode 2 client shim. The spawn and the tools
// drive the real engine task/background_output/background_cancel tools; the
// wake dedupe, the abort and the inspector drive the real BackgroundManager
// and ParentWakeSessionInspector over the shim. The H-RELOAD wave-4 row
// proves the reload lifecycle drains a live background manager.

function row(
  suffix: string,
  title: string,
  check: () => void | Promise<void>,
): {
  readonly suffix: string
  readonly title: string
  readonly kind: "hermetic"
  readonly is: IsRow[]
  readonly wave: 4
  readonly status: "checked"
  readonly check: () => void | Promise<void>
} {
  return { suffix, title, kind: "hermetic", is: ["IS-8"], wave: 4, status: "checked", check }
}

export const hOrchBackgroundRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "BG-SPAWN",
    "a background task launched through the real engine task tool creates the child session through the shim with the parent linkage and an internal-tagged admission, registers the task and answers background_output with the registered task view",
    checkBackgroundSpawn,
  ),
  row(
    "BG-WAKE-DEDUPE",
    "a finished background child wakes its parent exactly once when the idle event and the completion poll both arrive: the deferral dedupe collapses the second idle edge, the completion poll completes the task once and the gate admits one internal-tagged parent prompt",
    checkBackgroundWakeDedupe,
  ),
  row(
    "BG-ABORT",
    "aborting a running background task cancels it and routes the shim abort into exactly one child interrupt; a host whose interrupt never answers resolves the abort race false at the abort-with-timeout bound",
    async () => {
      await checkBackgroundAbortCancels()
      await checkAbortWithTimeoutBound()
    },
  ),
  row(
    "BG-INSPECTOR",
    "the parent-wake inspector reads the LATEST assistant tool state through the codec: a running tool block defers the wake, the completed block no longer defers and its output counts as parent-visible",
    checkInspectorSeesToolState,
  ),
  row(
    "BG-TOOLS",
    "background_output answers the registered task view for the launched task through the shim and background_cancel cancels a busy child through the shim abort",
    checkBackgroundTools,
  ),
])

export const hReloadBackgroundRows: ParityRow[] = defineGroup("H-RELOAD", [
  row(
    "BG-DRAIN",
    "a runtime stop with a live background manager aborts the tracked background child through the shim abort, so a reload cycle never leaks a running subagent",
    checkReloadDrainsBackgroundManager,
  ),
])
