import { ensureAdmissionStarted } from "./admission-start-watchdog"
import { isSessionExecutionSettled, type SessionLivenessInfo } from "./session-methods"
import type { V2ShimContext } from "./shim-context"

// The synchronous admission wait of the V1 prompt shim (plan task 30). It is
// deterministic against the admission that caused it: the 2.4.1 host stamps
// time.busy only after the admission call has returned (continuation
// samples: 2 ms after the second prompt started the row still read the
// previous busy/idle pair), so a settle-only wait returns the previous
// execution's answer. The caller snapshots the stamps before the admission
// and this wait lets the admission-start watchdog prove the execution
// started (re-waking once when the host swallowed the wake) before it
// accepts a settle: a busy stamp strictly newer than snapshot.busy means it
// started, an idle stamp strictly newer than snapshot.idle means it already
// started and settled. overallWaitMs bounds every wait, matching the V1 task
// tool's sync poll bound, so a stuck child interrupts and fails loud instead
// of hanging the parent; on the watchdog's never-started outcome the wait
// throws and the synchronous prompt never answers silently.

export type PromptWaitArgs = {
  readonly ctx: V2ShimContext
  readonly sessionID: string
  readonly signal: AbortSignal | null | undefined
  readonly pollMs: number
  readonly before: SessionLivenessInfo
  readonly startWindowMs: number
  readonly overallWaitMs: number
  readonly log: (message: string, detail?: unknown) => void
}

export async function waitForAdmittedExecution(args: PromptWaitArgs): Promise<void> {
  const { ctx, sessionID, signal, pollMs } = args
  const sleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, pollMs))
  const deadline = Date.now() + args.overallWaitMs
  const interruptIfExecuting = async (info: SessionLivenessInfo): Promise<void> => {
    if (!isSessionExecutionSettled(info)) await ctx.session.interrupt({ sessionID })
  }
  const waitSettled = async (): Promise<void> => {
    for (;;) {
      const info = await ctx.session.get({ sessionID })
      if (isSessionExecutionSettled(info)) return
      if (signal?.aborted || Date.now() >= deadline) {
        await interruptIfExecuting(info)
        if (signal?.aborted) return
        throw new Error(
          `v2 client shim: session ${sessionID} execution did not settle within ${String(args.overallWaitMs)}ms; the synchronous prompt aborted it`,
        )
      }
      await sleep()
    }
  }

  // A prompt admitted into an already executing session waits for the
  // running execution to settle and the sync prompt answers with its newest
  // assistant pair: the V1 sync prompt (POST /session/{id}/message) steers
  // the message into the running turn and blocks until that turn completes
  // (the V1 sync executors then fetch the newest assistant pair), so there
  // is no separately observable execution for this admission to wait for.
  if (!isSessionExecutionSettled(args.before)) return waitSettled()

  const outcome = await ensureAdmissionStarted({
    ctx,
    sessionID,
    signal,
    pollMs,
    before: args.before,
    startWindowMs: Math.min(args.startWindowMs, Math.max(args.overallWaitMs, 1)),
    log: args.log,
  })
  if (outcome === "started" || outcome === "rewoken") return waitSettled()
  if (outcome === "aborted") {
    const info = await ctx.session.get({ sessionID })
    await interruptIfExecuting(info)
    return
  }
  throw new Error(
    `v2 client shim: session ${sessionID} accepted the prompt admission but started no execution within ${String(args.startWindowMs)}ms even after the re-wake; the synchronous prompt cannot answer from the previous execution`,
  )
}
