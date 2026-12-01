import { defineGroup, type IsRow, type ParityRow } from "./rows"
import { checkTeamCreate, checkTeamLiveOnce } from "./rows-h-orch-team-flow-checks"
import { checkTeamShutdown, checkTeamTasksQuery } from "./rows-h-orch-team-lifecycle-checks"
import { checkTeamMemberErrorOnce, checkTeamStatusWake } from "./rows-h-orch-team-events-checks"
import { checkTeamGating, checkTeamTmux } from "./rows-h-orch-team-gating-checks"

// Wave-4 H-ORCH team rows (plan task 34, GAP-8): team mode runs over the
// OpenCode 2 client shim. The twelve team_* tools, the live delivery through
// the prompt gate, the member session routing, the four direct event handlers
// and the tool gate drive the real engine over the fake ctx with
// team_mode.enabled and a throwaway teams base dir.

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

export const hOrchTeamRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "TEAM-CREATE",
    "team_create builds the team directory under the configured base dir, spawns the member session through the shim with the lead parent linkage, registers it and leaves the member running on the team prompt admission",
    checkTeamCreate,
  ),
  row(
    "TEAM-LIVE-ONCE",
    "a team message to an idled member admits exactly one live prompt through the gate and a second message inside the hold window is not admitted, waiting unread in the mailbox instead",
    checkTeamLiveOnce,
  ),
  row(
    "TEAM-SHUTDOWN",
    "team_shutdown_request opens one request per member, team_approve_shutdown moves the member to shutdown_approved with approvedAt and team_reject_shutdown persists rejectedAt plus the reason while the member keeps its status",
    checkTeamShutdown,
  ),
  row(
    "TEAM-TASKS-QUERY",
    "team_task_create, list, get and update answer through the shim over the shared tasklist with the atomic claim persisting, and team_status plus team_list answer the run view",
    checkTeamTasksQuery,
  ),
  row(
    "TEAM-MEMBER-ERROR",
    "a member failure reported twice by the host (step then execution, same provider error) synthesizes one session.error, marks the member errored exactly once and notifies the lead with exactly one announcement",
    checkTeamMemberErrorOnce,
  ),
  row(
    "TEAM-STATUS-WAKE",
    "the translated session.status idle event flips the member to idle and the idle wake hint admits exactly one wake prompt for the unread mailbox, and deleting the lead session orphan-cleans the team directory",
    checkTeamStatusWake,
  ),
  row(
    "TEAM-GATING",
    "the composed engine tool gate vetoes a member on nested team_create and lead-only team_delete while the lead passes for its own team and team_list passes for everyone",
    checkTeamGating,
  ),
  row(
    "TEAM-TMUX",
    "tmux visualization activates only when the environment carries it: outside tmux the team still activates without a layout, a missing tmux binary skips the layout cleanly, and with the gates open the layout runs the full split, title, option, attach and layout command sequence",
    checkTeamTmux,
  ),
])
