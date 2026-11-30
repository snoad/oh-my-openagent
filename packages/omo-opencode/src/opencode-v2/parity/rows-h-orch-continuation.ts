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

// Wave-4 H-ORCH continuation rows (plan task 32): the boulder todo
// continuation, the compaction todo preservation, the /goal command state
// machine with its tools and idle continuation, and the ulw-loop lane run
// over the OpenCode 2 client shim through the prompt gate. No reload row:
// the compaction snapshot state is scoped to the adapter registration
// closure, so the reload lifecycle gains no process-wide dependency here.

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
