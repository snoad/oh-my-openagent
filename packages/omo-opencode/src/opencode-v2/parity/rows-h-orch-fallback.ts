import { hOrchFallbackOwnerChecks } from "./rows-h-orch-fallback-checks"
import { hOrchFallbackRuntimeChecks } from "./rows-h-orch-fallback-runtime-checks"
import { defineGroup, type ParityRow, type ParityRowGroupItem } from "./rows"

// Wave-4 H-ORCH fallback rows (plan task 33, GAP-8): every recorded host-2.4.1
// failure class replays through the real translator and drives the real V1
// fallback owners exactly once per execution; the watchdog row proves the
// first-prompt timer runs on the injectable test clock. The check bodies live
// in rows-h-orch-fallback-checks.ts.

function row(suffix: string, title: string, check: () => void | Promise<void>): ParityRowGroupItem {
  return { suffix, title, kind: "hermetic", is: ["IS-4", "IS-8"], wave: 4, status: "checked", check }
}

export const hOrchFallbackRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "FALLBACK-AUTH-401",
    "the recorded provider.auth failure synthesizes one V1 AuthenticationError and the model-fallback chain advances exactly once per execution",
    hOrchFallbackOwnerChecks.checkAuthClassFiresModelFallbackOnce,
  ),
  row(
    "FALLBACK-RATE-LIMIT-429",
    "the recorded rate-limit execution with ten host retry statuses dispatches the runtime-fallback retry exactly once",
    hOrchFallbackRuntimeChecks.checkRateLimitClassFiresRuntimeFallbackOnce,
  ),
  row(
    "FALLBACK-MODEL-NOT-FOUND",
    "the recorded model_not_found failure synthesizes one V1 ProviderModelNotFoundError and the model-fallback chain advances exactly once",
    hOrchFallbackOwnerChecks.checkModelNotFoundClassFiresModelFallbackOnce,
  ),
  row(
    "FALLBACK-CONTEXT-OVERFLOW",
    "the recorded context_length_exceeded failure runs the anthropic recovery compaction exactly once and neither fallback system retries it",
    hOrchFallbackOwnerChecks.checkOverflowClassRunsRecoveryOnce,
  ),
  row(
    "FALLBACK-TRANSPORT-ABORT",
    "the recorded provider.transport failure synthesizes one V1 ProviderConnectionError and the model-fallback chain advances exactly once",
    hOrchFallbackOwnerChecks.checkTransportClassFiresModelFallbackOnce,
  ),
  row(
    "FALLBACK-WATCHDOG-SCHEDULER",
    "the first-prompt watchdog arms on the translated user message of a silent subagent and fires its fallback on the injectable test clock, exactly once",
    hOrchFallbackRuntimeChecks.checkWatchdogFiresOnInjectableScheduler,
  ),
])
