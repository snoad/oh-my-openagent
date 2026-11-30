import { expect } from "./bun-test-shim"

import {
  dispatchInternalPrompt,
  releaseAllPromptAsyncReservationsForTesting,
} from "@oh-my-opencode/utils/prompt-async-gate"
import { createV2ClientShim } from "../client/v2-client-shim"
import { createFakeV2Context, type FakeV2Context, type FakeV2ContextOptions } from "./fake-v2-context"
import type { FakeSessionRecord } from "./fake-v2-session-store"

// The swallowed-wake rewake checks (plan task 30, live-run-2 of 20261128):
// the 2.4.1 host can accept a prompt admission into a completed session and
// never run it (the prompt hook fired, the steer row stayed parked in the
// host inbox, the session row kept its stamps for the whole wait). The fake
// host here models exactly that: the admission lands and no stamp ever
// moves. The shim must re-wake once through interrupt resume:true (the
// host's resume path promotes parked steering input on an idle session) and
// the synchronous lane must then fail loud instead of answering from the
// previous execution's snapshot; the async lane must re-wake detached while
// its 204 semantics stay intact.

const SYNC_SESSION = "ses_cont_rewake_sync"
const ASYNC_SESSION = "ses_cont_rewake_async"
const SEED_BUSY = Date.now() - 500
const SEED_IDLE = SEED_BUSY + 5

type RecordedInterrupt = { readonly sessionID: string; readonly resume: boolean | undefined }

// Seeds the host shape a completed session carries and keeps every
// admission's stamps frozen there: the host accepted the prompt but nothing
// ever executes.
function seedCompletedSession(record: FakeSessionRecord): void {
  record.busy = false
  record.info.time.busy = SEED_BUSY
  record.info.time.idle = SEED_IDLE
  record.info.outcome = "succeeded"
}

function neverRunningHostOptions(): { options: FakeV2ContextOptions; bind: (ctx: FakeV2Context) => void } {
  let ctxRef: FakeV2Context | undefined
  return {
    options: {
      onPromptAdmission: (input) => {
        const record = ctxRef?.__sessions.get(input.sessionID)
        if (record === undefined) return
        seedCompletedSession(record)
      },
    },
    bind: (ctx) => {
      ctxRef = ctx
    },
  }
}

async function createRewakeContext(
  recordInterrupts: Array<RecordedInterrupt>,
  sessionID: string,
): Promise<FakeV2Context> {
  const host = neverRunningHostOptions()
  const ctx: FakeV2Context = createFakeV2Context(host.options)
  host.bind(ctx)
  // Records without delegating: a real host's interrupt on an idle session
  // is a no-op that leaves the stamps untouched.
  ctx.session.interrupt = async (input) => {
    recordInterrupts.push({ sessionID: input.sessionID, resume: input.resume })
    return { interrupted: false }
  }
  await ctx.session.create({ id: sessionID })
  const record = ctx.__sessions.get(sessionID)
  if (record === undefined) throw new Error("the seeded session is missing")
  seedCompletedSession(record)
  return ctx
}

async function checkContinuationRewakeSync(): Promise<void> {
  // given: a host that accepts admissions on a completed session and never
  // runs them, with one recorded interrupt channel
  const interrupts: Array<RecordedInterrupt> = []
  const ctx = await createRewakeContext(interrupts, SYNC_SESSION)
  const shim = createV2ClientShim(ctx, {
    promptWaitPollMs: 1,
    promptExecutionStartWindowMs: 25,
    promptOverallWaitMs: 2000,
  })

  // when: a synchronous continuation is dispatched into the completed session
  try {
    const result = await dispatchInternalPrompt({
      mode: "sync",
      client: shim,
      sessionID: SYNC_SESSION,
      input: { path: { id: SYNC_SESSION }, body: { parts: [{ type: "text", text: "second run" }] } },
      source: "v2-parity:rewake:sync",
      settleMs: 0,
      queueBehavior: "defer",
    })

    // then: the host got exactly one re-wake interrupt carrying resume:true,
    // and the sync prompt fails loud instead of answering silently
    const record = ctx.__sessions.get(SYNC_SESSION)
    if (record === undefined) throw new Error("the seeded session is missing")
    expect(result.status).toBe("failed")
    if (result.status !== "failed") return
    expect(result.error).toBeInstanceOf(Error)
    if (result.error instanceof Error) {
      expect(result.error.message).toContain("accepted the prompt admission but started no execution")
      expect(result.error.message).toContain("re-wake")
    }
    expect(interrupts.length).toBe(1)
    expect(interrupts[0]?.sessionID).toBe(SYNC_SESSION)
    expect(interrupts[0]?.resume).toBe(true)
    expect(record.prompts.length).toBe(1)
  } finally {
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function checkContinuationRewakeAsync(): Promise<void> {
  // given: the same never-running host on the async lane
  const interrupts: Array<RecordedInterrupt> = []
  const ctx = await createRewakeContext(interrupts, ASYNC_SESSION)
  const shim = createV2ClientShim(ctx, {
    promptWaitPollMs: 1,
    promptExecutionStartWindowMs: 25,
    promptOverallWaitMs: 2000,
  })

  // when: a task-tool-shaped async continuation is dispatched
  try {
    const result = await dispatchInternalPrompt({
      mode: "async",
      client: shim,
      sessionID: ASYNC_SESSION,
      input: { path: { id: ASYNC_SESSION }, body: { parts: [{ type: "text", text: "second run" }] } },
      source: "v2-parity:rewake:async",
      settleMs: 0,
      queueBehavior: "defer",
    })

    // then: the dispatch keeps its 204 semantics and the detached watch
    // re-wakes the host through interrupt resume:true once the start window
    // expires with no execution
    expect(result.status).toBe("dispatched")
    const rewoke = await waitForInterrupt(interrupts, ASYNC_SESSION)
    expect(rewoke).toBe(true)
    expect(interrupts.length).toBe(1)
    expect(interrupts[0]?.resume).toBe(true)
  } finally {
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function waitForInterrupt(interrupts: Array<RecordedInterrupt>, sessionID: string): Promise<boolean> {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (interrupts.some((entry) => entry.sessionID === sessionID && entry.resume === true)) return true
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return false
}

export async function checkDelegationContinuationRewakeSync(): Promise<void> {
  await checkContinuationRewakeSync()
}

export async function checkDelegationContinuationRewakeAsync(): Promise<void> {
  await checkContinuationRewakeAsync()
}
