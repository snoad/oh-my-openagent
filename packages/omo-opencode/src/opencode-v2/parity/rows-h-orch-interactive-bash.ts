import { defineGroup, type IsRow, type ParityRow } from "./rows"
import {
  checkInteractiveBashAbsentWithNoTmuxBinary,
  checkInteractiveBashToolLifecycle,
  checkPollingReadsSessionThroughShim,
} from "./rows-h-orch-interactive-bash-checks"

// Wave-4 H-ORCH interactive bash rows (plan task 35): the availability gate
// follows the tmux binary on PATH, so IBASH-LIFECYCLE asserts the two-sided
// contract of its own environment (with tmux: registered tool driving a real
// session lifecycle; without tmux: unregistered tool on a working registry),
// the tmux-subagent poll reads the session through the shim, and IBASH-ABSENT
// re-proves the absent side in a child engine booted with tmux stripped from
// PATH.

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
    "the availability gate follows the tmux binary: with tmux resolved on PATH interactive_bash registers and drives a real tmux session lifecycle (new-session, list-sessions, kill-session); without tmux it stays unregistered while the grep and task registry tools keep working on the booted engine",
    checkInteractiveBashToolLifecycle,
  ),
  row(
    "IBASH-POLL",
    "the tmux-subagent poll loop reads the tracked session status and messages through the client shim",
    checkPollingReadsSessionThroughShim,
  ),
  row(
    "IBASH-ABSENT",
    "the availability gate follows the tmux binary in a child engine process too: with tmux stripped from the probe PATH interactive_bash registers nothing while the grep and task registry tools keep working",
    checkInteractiveBashAbsentWithNoTmuxBinary,
  ),
])
