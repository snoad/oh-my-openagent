import { defineGroup, type IsRow, type ParityRow } from "./rows"
import {
  checkInteractiveBashAbsentWithNoTmuxBinary,
  checkInteractiveBashToolLifecycle,
  checkPollingReadsSessionThroughShim,
} from "./rows-h-orch-interactive-bash-checks"

// Wave-4 H-ORCH interactive bash rows (plan task 35): the availability gate
// follows the tmux binary on PATH, the tool drives a real tmux session
// lifecycle over the shim-booted engine, the tmux-subagent poll reads the
// session through the shim, and with tmux unresolvable the tool stays off
// while the rest of the plugin keeps working.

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

export const hOrchInteractiveBashRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "IBASH-LIFECYCLE",
    "with tmux on PATH the interactive_bash tool registers and drives a real tmux session lifecycle (new-session, list-sessions, kill-session)",
    checkInteractiveBashToolLifecycle,
  ),
  row(
    "IBASH-POLL",
    "the tmux-subagent poll loop reads the tracked session status and messages through the client shim",
    checkPollingReadsSessionThroughShim,
  ),
  row(
    "IBASH-ABSENT",
    "with tmux unresolvable on PATH the interactive_bash tool registers nothing while the default registry tools and the task tool keep working",
    checkInteractiveBashAbsentWithNoTmuxBinary,
  ),
])
