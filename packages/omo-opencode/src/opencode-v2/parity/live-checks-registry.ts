import type { ParityRow } from "./rows"
import { pendingOutcome, type LiveCheck } from "./live-check-context"
import { checkNoPluginLoadError, checkPluginActive, checkPluginActiveWithin60s } from "./live-checks-plugin"
import { checkAgents } from "./live-checks-agents"
import { checkChatMessageAdmission, checkSystemTransform } from "./live-checks-session"
import { checkToolHooks } from "./live-check-tool-hooks"
import { checkToolRegistrationParity } from "./live-checks-tools"
import { checkPluginGrepCall } from "./live-checks-tools-grep"
import { checkDisabledToolsEffect } from "./live-checks-tools-disabled"
import { checkMcpTiers } from "./live-checks-mcp"
import { checkMcpSecretNonDisclosure } from "./live-checks-mcp-secret"
import { checkCommandsListed } from "./live-checks-commands"
import { checkEventPipeline, checkTranslatorBudget } from "./live-checks-events"
import { checkTaskToolDelegation } from "./live-checks-delegation"
import { checkBackgroundParentWake } from "./live-checks-parent-wake"
import { checkProcessBaseline } from "./live-checks-process-baseline"
// The todo continuation and explicit compaction live checks
import { checkTodoContinuationLive } from "./live-checks-todo-continuation"
import { checkExplicitCompactionLive } from "./live-checks-compaction"
import { checkContextFidelity } from "./live-check-context-fidelity"
import { checkLookerPermissionOrder } from "./live-checks-looker-permissions"
import { checkHostNotice, checkLocationEngines } from "./live-checks-host"
import { checkIsolation } from "./live-checks-isolation"

// The live check registry: one entry per live row id L-01..
// L-27, so no live row is ever without an owner. Rows whose owning task has
// not landed yet resolve to a pending stub with the owner as the reason;
// L-17, L-18 and L-19 are owned by other scripts and never execute here.

const CHECKS: Readonly<Record<string, LiveCheck>> = {
  "L-01": checkPluginActive,
  "L-02": checkNoPluginLoadError,
  "L-03": checkAgents,
  "L-04": checkToolRegistrationParity,
  "L-05": checkMcpTiers,
  "L-06": checkCommandsListed,
  "L-07": checkChatMessageAdmission,
  "L-08": checkSystemTransform,
  "L-09": checkToolHooks,
  "L-10": checkPluginGrepCall,
  "L-11": checkEventPipeline,
  "L-13": checkTaskToolDelegation,
  // The process baseline around the plugin reload
  "L-14": checkProcessBaseline,
  // The idle continuation and explicit compaction rows
  "L-12": checkTodoContinuationLive,
  "L-25": checkExplicitCompactionLive,
  "L-26": checkBackgroundParentWake,
  "L-15": checkIsolation,
  "L-16": checkDisabledToolsEffect,
  "L-20": checkPluginActiveWithin60s,
  "L-21": checkHostNotice,
  "L-22": checkLocationEngines,
  "L-23": checkMcpSecretNonDisclosure,
  "L-24": checkTranslatorBudget,
  // The request-fidelity row: the request after the scenario C tool call
  "L-27": checkContextFidelity,
  // The looker permission rule-order probe (GAP-2 looker share)
  "L-28": checkLookerPermissionOrder,
}

const OTHER_SCRIPT_OWNERS: Readonly<Record<string, string>> = {
  "L-17": "v2-tui-smoke.sh (stays pending with --skip-tui)",
  "L-18": "v2-v1-regression.sh (stays pending with --skip-v1)",
  "L-19": "v2-installed-package-smoke.sh (stays pending with --skip-installed)",
}

const PENDING_REASONS: Readonly<Record<string, string>> = {}

export function resolveLiveCheck(row: ParityRow, wave: number): LiveCheck {
  const otherOwner = OTHER_SCRIPT_OWNERS[row.id]
  if (otherOwner !== undefined) {
    return async () => pendingOutcome(row.id, `owned by ${otherOwner}`)
  }
  const check = CHECKS[row.id]
  // A check only executes at its own wave: a lower-wave runner records the
  // landed check as pending for that run instead of running it early.
  if (check !== undefined && row.wave <= wave) return check
  const reason =
    PENDING_REASONS[row.id] ??
    (check !== undefined
      ? `lands with wave ${row.wave}; the runner wave ${wave} does not execute it yet`
      : `wave ${row.wave} row; its owning task has not landed (runner wave ${wave})`)
  return async () => pendingOutcome(row.id, reason)
}

export function liveRowShouldExecute(row: ParityRow, wave: number): boolean {
  return row.kind === "live" && row.wave <= wave && OTHER_SCRIPT_OWNERS[row.id] === undefined
}
