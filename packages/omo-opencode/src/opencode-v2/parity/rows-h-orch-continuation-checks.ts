import { expect } from "./bun-test-shim"

import { AGENT_RECOVERY_PROMPT } from "../../hooks/compaction-context-injector/constants"
import { resetCompactionAdaptationStateForTesting } from "../hooks/adapt-compaction-hooks"
import { resetIdleContinuationStateForTesting } from "../hooks/adapt-idle-continuation"
import { resetHostIdleEdgeBridgeForTesting } from "../hooks/host-idle-edge-bridge"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import {
  continuationBoot,
  continuationCompletionOptions,
  fireIdleEdge,
  fireHostIdleHook,
  seedAssistantTurn,
  seedSessionTodos,
  stopContinuation,
  withIsolatedContinuationEnvironment,
} from "./rows-h-orch-continuation-boot"
import { admissionsOnto, settleTurns, waitForObservation } from "./rows-h-orch-background-checks"

// The todo-continuation check bodies of the wave-4 H-ORCH rows (plan task
// 32): the boulder todo continuation runs over the REAL engine hook through
// the client shim; the compaction-preservation bodies live in the sibling
// compaction checks file and the row ledger in rows-h-orch-continuation.ts.

const TODO_SESSION = "ses_cont_todo"
const DEDUPE_SESSION = "ses_cont_dedupe"

export const PENDING_TODOS = [
  { content: "write the parity row", status: "completed" },
  { content: "keep the boulder rolling", status: "pending" },
]

const CONTINUATION_DIRECTIVE = "[SYSTEM DIRECTIVE: OH-MY-OPENCODE - TODO CONTINUATION]"

function admissionTexts(ctx: Parameters<typeof admissionsOnto>[0], sessionID: string): string[] {
  return admissionsOnto(ctx, sessionID).map((admission) => String(admission["text"] ?? ""))
}

function occurrencesOf(texts: readonly string[], needle: string): number {
  return texts.reduce((count, text) => count + text.split(needle).length - 1, 0)
}

async function bootWithTodos(sessionID: string) {
  const completion = continuationCompletionOptions("parity continuation turn complete")
  const booted = await continuationBoot()
  completion.bind(booted.ctx)
  await booted.ctx.session.create({ id: sessionID, title: "continuation row" })
  await seedSessionTodos(booted.ctx, sessionID, PENDING_TODOS)
  return booted
}

// H-ORCH-TODO-CONT-ADMIT: one idle edge with a pending todo admits exactly
// one internal continuation through the gate; the next idle edge adds none
// (the enforcer cooldown), so the boulder never loops on one todo list.
export async function checkTodoContinuationAdmitsOnce(): Promise<void> {
  await withIsolatedContinuationEnvironment(async () => {
    resetIdleContinuationStateForTesting()
    resetHostIdleEdgeBridgeForTesting()
    const booted = await bootWithTodos(TODO_SESSION)
    const { ctx } = booted
    try {
      // the live host carries no session.idle event: the first edge arrives
      // through the experimental.idle hook bridge, fired twice for the same
      // edge window
      await fireHostIdleHook(ctx, TODO_SESSION)
      await fireHostIdleHook(ctx, TODO_SESSION)
      await waitForObservation(
        () =>
          admissionTexts(ctx, TODO_SESSION).some((text) => text.includes(CONTINUATION_DIRECTIVE)) ? true : undefined,
        "todo continuation admission",
      )
      await settleTurns()

      const admissions = admissionsOnto(ctx, TODO_SESSION)
      expect(admissions.length, "one idle edge admits exactly one continuation").toBe(1)
      expect(admissions[0]?.["metadata"]).toMatchObject({ omo: { internal: true } })
      expect(String(admissions[0]?.["text"] ?? "")).toContain(CONTINUATION_DIRECTIVE)
      expect(String(admissions[0]?.["text"] ?? "")).toContain("keep the boulder rolling")

      await fireIdleEdge(booted, TODO_SESSION)
      await settleTurns()
      expect(admissionsOnto(ctx, TODO_SESSION).length, "the next idle edge admits nothing").toBe(1)
    } finally {
      await stopContinuation(booted)
      releaseAllPromptAsyncReservationsForTesting()
      resetHostIdleEdgeBridgeForTesting()
    }
  })
}

// H-ORCH-TODO-CONT-DEDUPE: a pending todo plus a pending autocontinue (the
// recovery dispatch the compaction end drives through the same gate) admit
// each prompt content exactly once and never duplicate the autocontinue
// admission; later idle edges add nothing.
export async function checkTodoContinuationDedupeWithAutocontinue(): Promise<void> {
  await withIsolatedContinuationEnvironment(async () => {
    resetIdleContinuationStateForTesting()
    resetCompactionAdaptationStateForTesting()
    const completion = continuationCompletionOptions("post compaction turn complete")
    const booted = await continuationBoot()
    completion.bind(booted.ctx)
    const { ctx } = booted
    try {
      await ctx.session.create({ id: DEDUPE_SESSION, title: "dedupe row" })
      await seedAssistantTurn(ctx, DEDUPE_SESSION, "msg_dedupe_seed", "seeded assistant turn")
      await seedSessionTodos(ctx, DEDUPE_SESSION, PENDING_TODOS)

      ctx.__pushEvent({ type: "session.compaction.started", created: 1, data: { sessionID: DEDUPE_SESSION } })
      const record = ctx.__sessions.get(DEDUPE_SESSION)
      if (record === undefined) throw new Error(`unknown session ${DEDUPE_SESSION}`)
      ;(record.context as unknown[]).push({
        id: "msg_dedupe_tail",
        type: "user",
        time: { created: 7 },
        text: "compaction tail",
        files: [],
      })
      record.info.time.updated = (record.info.time.updated ?? 0) + 1
      await settleTurns()
      ctx.__pushEvent({
        type: "session.compaction.ended",
        created: 2,
        data: { sessionID: DEDUPE_SESSION, summary: "the finished summary" },
      })
      await waitForObservation(
        () =>
          admissionTexts(ctx, DEDUPE_SESSION).some((text) => text.includes(AGENT_RECOVERY_PROMPT)) ? true : undefined,
        "autocontinue recovery admission",
      )

      // the gate's semantic dedupe fingerprints all internal continuation
      // prompts as one intent, so the enforcer's injection coalesces into
      // the pending recovery dispatch instead of admitting a second prompt
      await fireIdleEdge(booted, DEDUPE_SESSION)
      await new Promise<void>((resolve) => setTimeout(resolve, 2500))
      await settleTurns()

      const texts = admissionTexts(ctx, DEDUPE_SESSION)
      expect(occurrencesOf(texts, AGENT_RECOVERY_PROMPT), "the autocontinue admission is not duplicated").toBe(1)
      expect(admissionsOnto(ctx, DEDUPE_SESSION).length, "one idle edge sequence admits ONE admission, not two").toBe(1)
      await fireIdleEdge(booted, DEDUPE_SESSION)
      await new Promise<void>((resolve) => setTimeout(resolve, 2500))
      await settleTurns()
      expect(admissionsOnto(ctx, DEDUPE_SESSION).length, "the next idle edge adds nothing").toBe(1)
    } finally {
      await stopContinuation(booted)
      releaseAllPromptAsyncReservationsForTesting()
      resetCompactionAdaptationStateForTesting()
    }
  })
}
