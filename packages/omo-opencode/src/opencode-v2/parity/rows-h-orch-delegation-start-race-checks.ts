import { expect } from "./bun-test-shim"

import {
  dispatchInternalPrompt,
  releaseAllPromptAsyncReservationsForTesting,
  releasePromptAsyncReservation,
} from "@oh-my-opencode/utils/prompt-async-gate"
import { createV2ClientShim } from "../client/v2-client-shim"
import type { V1MessageWithParts } from "../client/shape-codec-types"
import { createFakeV2Context, type FakeV2Context, type FakeV2ContextOptions } from "./fake-v2-context"
import type { FakeSessionRecord } from "./fake-v2-session-store"
import { assistantEntry, FIRST_ANSWER, SECOND_ANSWER, userEntry } from "./rows-h-orch-delegation-continuation-checks"

// The admission-start race row (plan task 30): the 2.4.1 host stamps
// time.busy only AFTER the admission call has returned (continuation
// samples: 2 ms into the second prompt the row still read the previous
// busy/idle pair, which the settled rule calls settled). A sync wait that
// polls only for settled therefore returns the PREVIOUS execution's answer
// on every continuation; the wait must observe a stamp newer than its
// pre-admission snapshot before it accepts a settle. The fake stamps
// synchronously, so the row models the late stamp on the observation
// channel: reads of the session row return the frozen pre-admission pair
// from each admission until a timer releases them, and the completion lands
// a tick later so host order is stamp then settle.

const START_RACE_SESSION = "ses_cont_race"

// The pre-fix wait can return before any assistant exists, so the response
// may carry the not-found envelope; an empty text keeps the RED readable.
function responseTextOf(response: { data?: V1MessageWithParts }): string {
  return (response.data?.parts ?? []).map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("\n")
}

function completeExecutionHostShaped(record: FakeSessionRecord, id: string, text: string, userText: string): void {
  record.busy = false
  record.info.time.busy = Date.now()
  record.info.time.idle = Date.now()
  record.info.outcome = "succeeded"
  record.context.push(userEntry(`${id}-u`, userText), assistantEntry(`${id}-a`, text))
}

async function checkContinuationStartRace(): Promise<void> {
  // given: a host whose stamps stay invisible for one tick after each
  // admission
  let ctxRef: FakeV2Context | undefined
  let secondAdmission = false
  let holdStale = false
  let staleBusy: number | undefined
  let staleIdle: number | undefined
  const options: FakeV2ContextOptions = {
    onPromptAdmission: (input) => {
      const record = ctxRef?.__sessions.get(input.sessionID)
      if (record === undefined) return
      holdStale = true
      setTimeout(() => {
        holdStale = false
      }, 0)
      const which = secondAdmission ? "2" : "1"
      const text = secondAdmission ? SECOND_ANSWER : FIRST_ANSWER
      setTimeout(() => {
        setTimeout(() => {
          const rec = ctxRef?.__sessions.get(input.sessionID)
          if (rec === undefined) return
          completeExecutionHostShaped(rec, `${input.messageID}-${which}`, text, input.text)
        }, 0)
      }, 0)
    },
  }
  const ctx: FakeV2Context = createFakeV2Context(options)
  ctxRef = ctx
  const originalGet = ctx.session.get.bind(ctx.session)
  ctx.session.get = async (input) => {
    const info = await originalGet(input)
    if (input.sessionID !== START_RACE_SESSION) return info
    if (!holdStale) {
      staleBusy = info.time.busy
      staleIdle = info.time.idle
      return info
    }
    return { ...info, time: { ...info.time, busy: staleBusy, idle: staleIdle } }
  }
  const shim = createV2ClientShim(ctx, { promptWaitPollMs: 1 })
  await ctx.session.create({ id: START_RACE_SESSION })

  // when: two synchronous dispatches against one session whose second
  // admission stamps busy only after it returns
  try {
    const first = await dispatchInternalPrompt({
      mode: "sync",
      client: shim,
      sessionID: START_RACE_SESSION,
      input: { path: { id: START_RACE_SESSION }, body: { parts: [{ type: "text", text: "first run" }] } },
      source: "v2-parity:cont-race:first",
      settleMs: 0,
      queueBehavior: "defer",
    })
    expect(first.status).toBe("dispatched")
    if (first.status !== "dispatched") return
    expect(responseTextOf(first.response as { data?: V1MessageWithParts })).toContain(FIRST_ANSWER)
    releasePromptAsyncReservation(START_RACE_SESSION, "v2-parity:cont-race:first")

    secondAdmission = true
    const second = await dispatchInternalPrompt({
      mode: "sync",
      client: shim,
      sessionID: START_RACE_SESSION,
      input: { path: { id: START_RACE_SESSION }, body: { parts: [{ type: "text", text: "second run" }] } },
      source: "v2-parity:cont-race:second",
      settleMs: 0,
      queueBehavior: "defer",
    })
    expect(second.status).toBe("dispatched")
    if (second.status !== "dispatched") return
    // then: the wait returns the second execution's answer because it saw
    // the admitted execution start (busy newer than the snapshot) and
    // settle, never the stale first snapshot
    expect(responseTextOf(second.response as { data?: V1MessageWithParts })).toContain(SECOND_ANSWER)
    expect(responseTextOf(second.response as { data?: V1MessageWithParts })).not.toContain(FIRST_ANSWER)
  } finally {
    releaseAllPromptAsyncReservationsForTesting()
  }
}

export async function checkDelegationContinuationStartRace(): Promise<void> {
  await checkContinuationStartRace()
}
