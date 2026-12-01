import { expect } from "./bun-test-shim"

import type { SessionMessageInfo } from "@opencode/client"
import {
  dispatchInternalPrompt,
  releaseAllPromptAsyncReservationsForTesting,
  releasePromptAsyncReservation,
} from "@oh-my-opencode/utils/prompt-async-gate"
import { createV2ClientShim } from "../client/v2-client-shim"
import type { V1MessageWithParts } from "../client/shape-codec-types"
import { createFakeV2Context, type FakeV2Context, type FakeV2ContextOptions } from "./fake-v2-context"
import type { FakeSessionRecord } from "./fake-v2-session-store"

// The continuation-liveness check body of the wave-4 H-ORCH delegation rows
// (plan task 30 review): the pinned host keeps outcome set across a new
// prompt (live probe 20261129: mid-second-execution the row read outcome
// "succeeded" with a busy stamp newer than the old idle), so the shim's
// settled rule must key on the busy/idle stamps, never on outcome. The fake
// session store stamps the same wall-clock busy values the host does, which
// is what this row pins.

const SESSION = "ses_cont"
export const FIRST_ANSWER = "first execution answer"
export const SECOND_ANSWER = "second execution answer"

export function assistantEntry(id: string, text: string): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "explore",
    model: { id: "gpt-fake", providerID: "openai" },
    content: [{ type: "text", text }],
    finish: "stop",
    time: { created: Date.now(), completed: Date.now() + 1 },
  }
}

export function userEntry(id: string, text: string): SessionMessageInfo {
  return { id, type: "user", time: { created: Date.now() }, text, files: [] }
}

// Host-shaped execution end: busy cleared, idle stamped (one millisecond
// back, so any later admission stamps a strictly newer busy), the user and
// assistant entries recorded in order.
function completeExecution(record: FakeSessionRecord, id: string, text: string, userText: string): void {
  record.busy = false
  record.info.time.busy = undefined
  record.info.time.idle = Date.now() - 1
  record.context.push(userEntry(`${id}-u`, userText), assistantEntry(`${id}-a`, text))
}

async function checkContinuationLiveness(): Promise<void> {
  // given
  let ctxRef: FakeV2Context | undefined
  let secondAdmission = false
  const options: FakeV2ContextOptions = {
    onPromptAdmission: (input) => {
      const record = ctxRef?.__sessions.get(input.sessionID)
      if (record === undefined) return
      if (!secondAdmission) {
        completeExecution(record, `${input.messageID}-1`, FIRST_ANSWER, input.text)
        record.info.outcome = "succeeded"
        return
      }
      // The second execution's answer lands only when it settles (next tick),
      // so a wait that returns early reads the stale first snapshot.
      setTimeout(() => {
        const rec = ctxRef?.__sessions.get(input.sessionID)
        if (rec === undefined) return
        completeExecution(rec, `${input.messageID}-2`, SECOND_ANSWER, input.text)
      }, 0)
    },
  }
  const ctx: FakeV2Context = createFakeV2Context(options)
  ctxRef = ctx
  const shim = createV2ClientShim(ctx, { promptWaitPollMs: 1 })
  await ctx.session.create({ id: SESSION })

  // then, first: the settled rule reads the seeded host shapes through status
  const record = ctx.__sessions.get(SESSION)
  if (record === undefined) throw new Error("the seeded session is missing")
  record.busy = true
  record.info.time.busy = Date.now() + 10
  record.info.time.idle = Date.now() + 5
  record.info.outcome = "succeeded"
  const midExecution = (await shim.session.status()).data
  if (midExecution === undefined) throw new Error("the status map is missing")
  expect(midExecution[SESSION]).toEqual({ type: "busy" })
  record.info.time.idle = Date.now() + 20
  expect((await shim.session.status()).data).toMatchObject({ [SESSION]: { type: "idle" } })
  record.busy = false
  record.info.time.busy = undefined
  record.info.time.idle = undefined
  record.info.outcome = undefined

  // when: two synchronous dispatches against one session
  try {
    const first = await dispatchInternalPrompt({
      mode: "sync",
      client: shim,
      sessionID: SESSION,
      input: { path: { id: SESSION }, body: { parts: [{ type: "text", text: "first run" }] } },
      source: "v2-parity:cont:first",
      settleMs: 0,
      queueBehavior: "defer",
    })
    expect(first.status).toBe("dispatched")
    if (first.status !== "dispatched") return
    expect(pairTextOf(first.response as { data: V1MessageWithParts })).toContain(FIRST_ANSWER)
    // The gate's post-dispatch hold would reserve the session for the second
    // dispatch; the real continuation lane releases it through the retry
    // helper on the same seam.
    releasePromptAsyncReservation(SESSION, "v2-parity:cont:first")

    secondAdmission = true
    const second = await dispatchInternalPrompt({
      mode: "sync",
      client: shim,
      sessionID: SESSION,
      input: { path: { id: SESSION }, body: { parts: [{ type: "text", text: "second run" }] } },
      source: "v2-parity:cont:second",
      settleMs: 0,
      queueBehavior: "defer",
    })
    expect(second.status).toBe("dispatched")
    if (second.status !== "dispatched") return
    // then: the second dispatch returns the second answer, never the stale
    // first snapshot an outcome-keyed wait would have served
    expect(pairTextOf(second.response as { data: V1MessageWithParts })).toContain(SECOND_ANSWER)
    expect(pairTextOf(second.response as { data: V1MessageWithParts })).not.toContain(FIRST_ANSWER)
  } finally {
    releaseAllPromptAsyncReservationsForTesting()
  }
}

function pairTextOf(response: { data: V1MessageWithParts }): string {
  return (response.data.parts ?? []).map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("\n")
}

export async function checkDelegationContinuationLiveness(): Promise<void> {
  await checkContinuationLiveness()
}
