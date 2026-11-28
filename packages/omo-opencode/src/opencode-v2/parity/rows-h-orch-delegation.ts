import {
  checkDelegationSyncAbort,
  checkDelegationSyncChild,
  checkDelegationUnknownCategory,
} from "./rows-h-orch-delegation-lane-checks"
import { checkDelegationCategoryRouting, checkDelegationCreateMapping } from "./rows-h-orch-delegation-mapping-checks"
import { defineGroup, type ParityRow } from "./rows"

// Wave-4 H-ORCH delegation rows (plan task 30): the delegation lanes run on
// OpenCode 2 through the client shim. The check bodies live in
// rows-h-orch-delegation-checks.ts (each drives the real engine task tool
// execute against the fixture-backed fake ctx in an isolated environment).

export const hOrchDelegationRows: ParityRow[] = defineGroup("H-ORCH", [
  {
    suffix: "CREATE-MAPPING",
    title:
      "the shim create maps the V1 delegation extras onto the native SessionCreateInput fields and records the omo.delegate linkage through the task-29 metadata mutex",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationCreateMapping,
  },
  {
    suffix: "SYNC-CHILD",
    title:
      "the real engine task tool creates the child session with the requested agent and parent, targets it through agents: [{ name }] and returns the V1 <task_metadata> block",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationSyncChild,
  },
  {
    suffix: "SYNC-ABORT",
    title:
      "aborting a synchronous delegation interrupts the child exactly once (the handed-back abort sees the idle child) and the tool returns the V1 aborted text",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationSyncAbort,
  },
  {
    suffix: "UNKNOWN-CATEGORY",
    title: "an unknown category yields the V1 error text and creates no child session",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationUnknownCategory,
  },
  {
    suffix: "CATEGORY-ROUTING",
    title:
      "the delegation generation params applySessionPromptParams records reach the V2 request options through the task-17 context hook, never around it",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationCategoryRouting,
  },
])
