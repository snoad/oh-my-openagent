import { defineGroup, type IsRow, type ParityRow } from "./rows"
import {
  checkTodoContinuationAdmitsOnce,
  checkTodoContinuationDedupeWithAutocontinue,
} from "./rows-h-orch-continuation-checks"
import {
  checkCompactionTodosNoOverwrite,
  checkCompactionTodosRestoreOnLoss,
} from "./rows-h-orch-continuation-compaction-checks"
import { checkGoalSubsystem, checkUlwLoopSubsystem } from "./rows-h-orch-continuation-goal-checks"
import {
  checkIdleBridgeCacheBounded,
  checkIdleBridgeSkippedTwinLeavesNoRecord,
  checkIdleBridgeSameSourceDelivers,
  checkIdleBridgeTwinsCollapseOnce,
  checkIdleBridgeWindowExpires,
} from "./rows-h-orch-idle-bridge-checks"

// Wave-4 H-ORCH continuation rows (plan task 32): the boulder todo
// continuation, the compaction todo preservation, the host idle-edge bridge,
// the /goal command state machine with its tools and idle continuation, and
// the ulw-loop lane run over the OpenCode 2 client shim through the prompt
// gate. No H-RELOAD row: the compaction snapshot state is scoped to the
// adapter registration closure, and the idle bridge keeps only a module-level
// edge cache that is time windowed and pruned on every record, while its hook
// registration follows the host plugin instance lifecycle like every other
// adapter, so a reload re-registers it and gains no process-wide dependency
// worth a row.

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

export const hOrchContinuationRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "TODO-CONT-ADMIT",
    "a pending todo on an idle edge admits exactly one internal continuation through the gate and the next idle edge adds none",
    checkTodoContinuationAdmitsOnce,
  ),
  row(
    "TODO-CONT-DEDUPE",
    "a pending todo plus a pending autocontinue on the same compaction edge sequence admit ONE continuation prompt through the gate, never duplicating the autocontinue admission on later edges",
    checkTodoContinuationDedupeWithAutocontinue,
  ),
  row(
    "COMPACT-TODO-RESTORE",
    "the compaction lifecycle keeps the todos: the started event captures the plugin store snapshot and the ended event restores it through updateSessionMetadata when the host store lost them",
    checkCompactionTodosRestoreOnLoss,
  ),
  row(
    "COMPACT-TODO-NOOVER",
    "a detailed todo list present after compaction is never overwritten by the snapshot restore",
    checkCompactionTodosNoOverwrite,
  ),
  row(
    "IDLE-BRIDGE-SAME-SOURCE",
    "two genuine idle edges of one source 300ms apart consult the idle owners twice: the bridge twin window never suppresses a same-source edge, hook or translated",
    checkIdleBridgeSameSourceDelivers,
  ),
  row(
    "IDLE-BRIDGE-TWIN",
    "a translated idle edge and its host hook twin within the twin window collapse to exactly one owner consultation in either order",
    checkIdleBridgeTwinsCollapseOnce,
  ),
  row(
    "IDLE-BRIDGE-TWIN-NO-RECORD",
    "a skipped twin records nothing: after hook A and its skipped translated twin, a genuine hook B 300ms after A still delivers, and the mirrored order holds",
    checkIdleBridgeSkippedTwinLeavesNoRecord,
  ),
  row(
    "IDLE-BRIDGE-WINDOW",
    "the twin window expires: a translated edge 600ms after the hook dispatch delivers a second owner consultation",
    checkIdleBridgeWindowExpires,
  ),
  row(
    "IDLE-BRIDGE-BOUNDED",
    "200 hook edges over 200 sessions with a 100ms advancing clock deliver every edge while the pruned edge cache stays under 20 entries",
    checkIdleBridgeCacheBounded,
  ),
  row(
    "GOAL",
    "the /goal prompt admission runs the V1 goal state machine through the task-16 interception, the goal tools round-trip through the goal.enabled gate and an active goal admits one internal-tagged continuation through the gate whose repeat edge coalesces instead of prompting twice",
    checkGoalSubsystem,
  ),
  row(
    "ULW-LOOP",
    "the /ulw-execute template reaches the chat.message lane through the admitted prompt with the context block and session agent recorded, and the ulw lane session admits exactly one internal-tagged goal continuation on the idle edge",
    checkUlwLoopSubsystem,
  ),
])
