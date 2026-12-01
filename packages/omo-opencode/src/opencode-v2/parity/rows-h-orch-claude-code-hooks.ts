import { defineGroup, type IsRow, type ParityRow } from "./rows"
import {
  checkClaudeCodeHooksAbsentWithoutConfig,
  checkClaudeCodeMappedHooksRun,
} from "./rows-h-orch-claude-code-hooks-checks"

// Wave-4 H-ORCH Claude Code hooks rows (plan task 35): the mapped surfaces
// run the configured Claude Code command hooks over the shim. The tool
// execute.before/after adapter events drive PreToolUse and PostToolUse, the
// translated session.idle edge drives the Stop half of the event handler and
// the session compaction drive drives PreCompact; with an empty settings
// file none of them run.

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

export const hOrchClaudeCodeHooksRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "CC-HOOKS-MAPPED",
    "the mapped Claude Code hook surfaces run over the shim: PreToolUse and PostToolUse on the tool execute adapter events, the Stop hooks on the translated session.idle edge and PreCompact on the session compaction drive",
    checkClaudeCodeMappedHooksRun,
  ),
  row(
    "CC-HOOKS-UNCONFIGURED",
    "with an empty Claude Code settings hooks section none of the mapped surfaces run a hook command",
    checkClaudeCodeHooksAbsentWithoutConfig,
  ),
])
