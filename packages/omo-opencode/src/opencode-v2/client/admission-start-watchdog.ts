import { isSessionExecutionSettled, type SessionLivenessInfo } from "./session-methods"
import type { V2ShimContext } from "./shim-context"

// The admission-start watchdog (plan task 30): the 2.4.1 host can accept a
// prompt admission into a completed session and never run it (live-run-2 of
// 20261128: prepare fired, the session row kept the previous busy/idle pair,
// outcome stayed succeeded for the whole wait). The prompt gate's dispatch
// resolves, so the caller sees success while the steer row sits parked in
// the host inbox. This watchdog watches for the execution the admission
// should have started and re-rings the host doorbell once when it does not:
// interrupt with resume:true re-runs the host's interrupt resume path, which
// finds the parked steer inbox row and wakes the session runner for it. A
// second window that still shows no started execution settles the outcome:
// the synchronous lane must never answer silently, it fails loud.

export type AdmissionStartOutcome = "started" | "rewoked" | "aborted" | "never-started"

export type AdmissionStartWatchArgs = {
  readonly ctx: V2ShimContext
  readonly sessionID: string
  readonly signal: AbortSignal | null | undefined
  readonly pollMs: number
  readonly before: SessionLivenessInfo
  readonly startWindowMs: number
  readonly log: (message: string, detail?: unknown) => void
}

function isAdmissionStarted(info: SessionLivenessInfo, before: SessionLivenessInfo): boolean {
  const busy = info.time.busy
  if (busy !== undefined && (before.time.busy === undefined || busy > before.time.busy)) return true
  const idle = info.time.idle
  return idle !== undefined && (before.time.idle === undefined || idle > before.time.idle)
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Waits until a stamp newer than the pre-admission snapshot proves the
// admitted execution ran, re-waking once through interrupt resume:true when
// the first window expires. Stamps never move backward and the pre-prompt
// state is exactly the snapshot, so neither proof can fire on the previous
// execution.
export async function ensureAdmissionStarted(args: AdmissionStartWatchArgs): Promise<AdmissionStartOutcome> {
  const { ctx, sessionID, signal, pollMs, before, log } = args
  const waitForStart = async (windowMs: number): Promise<boolean> => {
    const windowEnd = Date.now() + windowMs
    for (;;) {
      const info = await ctx.session.get({ sessionID })
      if (isAdmissionStarted(info, before)) return true
      if (signal?.aborted) return false
      if (Date.now() >= windowEnd) return false
      await sleep(pollMs)
    }
  }

  if (await waitForStart(args.startWindowMs)) return "started"
  if (signal?.aborted) return "aborted"
  // The host accepted the admission (the prompt hook fired, the steer row is
  // parked) but the runner never started. interrupt resume:true is the
  // sanctioned re-wake: an idle session's interrupt is a no-op whose resume
  // path promotes parked steering input and wakes the runner for it.
  log(
    `v2 client shim: session ${sessionID} was admitted but started no execution within ${String(args.startWindowMs)}ms; re-waking through interrupt resume`,
    { sessionID },
  )
  await ctx.session.interrupt({ sessionID, resume: true })
  if (await waitForStart(args.startWindowMs)) return "rewoked"
  if (signal?.aborted) return "aborted"
  log(`v2 client shim: session ${sessionID} still started no execution after the re-wake`, { sessionID })
  return "never-started"
}

type PromptAsyncWatchArgs = {
  readonly ctx: V2ShimContext
  readonly sessionID: string
  readonly pollMs: number
  readonly before: SessionLivenessInfo
  readonly startWindowMs: number
  readonly log: (message: string, detail?: unknown) => void
}

// The async lane's watch (task 30): the V1 task tool admits through
// promptAsync and polls the child itself, so nobody waits for the execution
// to start. The watch runs detached: on the swallowed-wake shape it re-wakes
// the host once and logs loudly when even that does not start an execution,
// leaving the tool's own poll bound to produce the tool-visible failure.
export async function watchAdmittedExecutionAsync(args: PromptAsyncWatchArgs): Promise<void> {
  if (!isSessionExecutionSettled(args.before)) return
  const outcome = await ensureAdmissionStarted({
    ctx: args.ctx,
    sessionID: args.sessionID,
    signal: undefined,
    pollMs: args.pollMs,
    before: args.before,
    startWindowMs: args.startWindowMs,
    log: args.log,
  })
  if (outcome === "never-started") {
    args.log(
      `v2 client shim: session ${args.sessionID} accepted the prompt admission but started no execution even after the re-wake; the admitted prompt will fail the caller's poll bound`,
      { sessionID: args.sessionID },
    )
  }
}
