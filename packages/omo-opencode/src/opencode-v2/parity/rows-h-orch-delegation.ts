import {
  checkDelegationSyncAbort,
  checkDelegationSyncChild,
  checkDelegationUnknownCategory,
} from "./rows-h-orch-delegation-lane-checks"
import { checkDelegationContinuationLiveness } from "./rows-h-orch-delegation-continuation-checks"
import { checkDelegationContinuationStartRace } from "./rows-h-orch-delegation-start-race-checks"
import {
  checkDelegationContinuationRewakeAsync,
  checkDelegationContinuationRewakeSync,
} from "./rows-h-orch-delegation-rewake-checks"
import { checkDelegationContinuationSnapshotRefresh } from "./rows-h-orch-delegation-cache-checks"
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
      "the shim create maps the V1 delegation extras onto the native SessionCreateInput fields, proven against the pinned client types",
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
    suffix: "CONTINUATION-LIVENESS",
    title:
      "a second execution on a completed session still waits: the shim's settled rule keys on busy newer than idle because the host keeps outcome set across prompts (live probe 20261129)",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationContinuationLiveness,
  },
  {
    suffix: "CONTINUATION-START-RACE",
    title:
      "the synchronous wait is deterministic against its own admission: a host that stamps busy only after the admission returns (live t=2ms shape) no longer lets the wait return the previous execution's answer",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationContinuationStartRace,
  },
  {
    suffix: "CONTINUATION-REWAKE-SYNC",
    title:
      "a host that accepts a continuation admission on a completed session and never runs it gets one interrupt resume:true re-wake, and the synchronous prompt fails loud instead of answering silently (live-run-2 shape)",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationContinuationRewakeSync,
  },
  {
    suffix: "CONTINUATION-REWAKE-ASYNC",
    title:
      "the task-tool async continuation lane keeps its 204 semantics and re-wakes a never-running host once through interrupt resume:true after the start window",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationContinuationRewakeAsync,
  },
  {
    suffix: "CONTINUATION-CACHE-REFRESH",
    title:
      "a messages read that landed mid-execution is not served forever: the snapshot cache refetches when the session row stamps move, so the sync poller sees the completed assistant (live attempt-2 run 1 shape)",
    kind: "hermetic",
    is: ["IS-8"],
    wave: 4,
    status: "checked",
    check: checkDelegationContinuationSnapshotRefresh,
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
