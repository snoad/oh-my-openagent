import type {
  AgentPartInput,
  FilePartInput,
  SessionPromptAsyncData,
  SessionPromptData,
  SubtaskPartInput,
  TextPartInput,
} from "@opencode-ai/sdk"
import type { SessionPromptInput } from "@opencode/client"
import { toV2PromptInput } from "./prompt-input-codec"
import { admitPrompt } from "./prompt-raw"
import { isSessionExecutionSettled, type SessionLivenessInfo } from "./session-methods"
import { ensureSessionSnapshot, type SessionSnapshotCache } from "./session-snapshot-cache"
import type { V2ShimContext } from "./shim-context"
import type { V1Part } from "./shape-codec-types"
import type { V1SessionShimSurface } from "./v1-client-surface"
import { v1NotFound, v1Success } from "./v1-client-surface"

// The admission methods of the V2 client shim (plan task 12). Both route the
// V1 prompt body through the toV2PromptInput codec and the single raw
// admission call site (prompt-raw.ts). promptAsync returns the V1 204 envelope
// once the admission is accepted; prompt is deterministic against the
// admission that caused it: it snapshots the session stamps before the
// admission, waits until the execution this admission started is observed
// (a busy stamp newer than the snapshot) and then settles (idle at or after
// that busy), interrupting the session when the caller's abort signal fires,
// and answers with the newest assistant pair built through toV1Messages. If
// the host starts no execution within the start window the wait logs one
// line and returns.

const PROMPT_ROUTE = "/session/{id}/message"
const PROMPT_ASYNC_ROUTE = "/session/{id}/prompt_async"

type V1AsyncPromptOptions = Omit<SessionPromptAsyncData, "url">
type V1SyncPromptOptions = Omit<SessionPromptData, "url">
type V1PromptBody = NonNullable<V1AsyncPromptOptions["body"]>
type V1PromptPath = { readonly id: string } | string

export type V2PromptMethodDeps = {
  readonly ctx: V2ShimContext
  readonly cache: SessionSnapshotCache
  readonly waitPollMs: number
  readonly executionStartWindowMs: number
  readonly log: (message: string, detail?: unknown) => void
}

function sessionIDOf(path: V1PromptPath): string {
  return typeof path === "string" ? path : path.id
}

// The V1 REST body carries input parts; the prompt codec consumes V1 parts
// (the output form, whose ids the V1 server assigns). The ids below are
// synthesized the same way and are never read by the codec. Subtask parts
// have no OpenCode 2 admission equivalent and fail loud.
function admissionParts(
  sessionID: string,
  parts: ReadonlyArray<TextPartInput | FilePartInput | AgentPartInput | SubtaskPartInput>,
): V1Part[] {
  const messageID = `${sessionID}:admission`
  return parts.map((part, index) => {
    const id = part.id ?? `${messageID}:${index}`
    if (part.type === "text") return { id, sessionID, messageID, type: "text", text: part.text }
    if (part.type === "file") {
      return {
        id,
        sessionID,
        messageID,
        type: "file",
        mime: part.mime,
        url: part.url,
        ...(part.filename === undefined ? {} : { filename: part.filename }),
      }
    }
    if (part.type === "agent") return { id, sessionID, messageID, type: "agent", name: part.name }
    throw new Error(`v2 client shim: V1 prompt part type "${part.type}" has no OpenCode 2 admission equivalent`)
  })
}

async function admit(
  ctx: V2ShimContext,
  cache: SessionSnapshotCache,
  sessionID: string,
  body: V1PromptBody | undefined,
): Promise<void> {
  const input: SessionPromptInput = toV2PromptInput({
    sessionID,
    parts: admissionParts(sessionID, body?.parts ?? []),
    ...(body?.agent === undefined ? {} : { agent: body.agent }),
  })
  cache.invalidate(sessionID)
  await admitPrompt(ctx, input)
}

type PromptWaitArgs = {
  readonly ctx: V2ShimContext
  readonly sessionID: string
  readonly signal: AbortSignal | null | undefined
  readonly pollMs: number
  readonly before: SessionLivenessInfo
  readonly log: (message: string, detail?: unknown) => void
  readonly startWindowMs: number
}

// The synchronous wait, deterministic against the admission that caused it
// (task 30): the 2.4.1 host stamps time.busy only after the admission call
// has returned (continuation samples: 2 ms after the second prompt started
// the row still read the previous busy/idle pair), so a settle-only wait
// returns the previous execution's answer. The wait therefore snapshots the
// stamps before the admission (before) and, on a settled snapshot, holds
// until a stamp newer than the snapshot proves this admission's execution
// ran: a busy stamp strictly newer than snapshot.busy means it started (the
// settle loop then takes over), and an idle stamp strictly newer than
// snapshot.idle means it already started and settled. Stamps never move
// backward and the pre-prompt state is exactly the snapshot, so neither
// proof can fire on the previous execution. startWindowMs bounds the hold:
// if the host starts no execution within the window the wait logs one line
// and returns.
async function waitForAdmittedExecution(args: PromptWaitArgs): Promise<void> {
  const { ctx, sessionID, signal, pollMs } = args
  const sleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, pollMs))
  const interruptIfExecuting = async (info: SessionLivenessInfo): Promise<void> => {
    if (!isSessionExecutionSettled(info)) await ctx.session.interrupt({ sessionID })
  }
  const waitSettled = async (): Promise<void> => {
    for (;;) {
      const info = await ctx.session.get({ sessionID })
      if (isSessionExecutionSettled(info)) return
      if (signal?.aborted) return interruptIfExecuting(info)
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

  const snapshotBusy = args.before.time.busy
  const snapshotIdle = args.before.time.idle
  const started = (info: SessionLivenessInfo): boolean => {
    const busy = info.time.busy
    if (busy !== undefined && (snapshotBusy === undefined || busy > snapshotBusy)) return true
    const idle = info.time.idle
    return idle !== undefined && (snapshotIdle === undefined || idle > snapshotIdle)
  }
  const deadline = Date.now() + args.startWindowMs
  for (;;) {
    const info = await ctx.session.get({ sessionID })
    if (started(info)) return waitSettled()
    if (signal?.aborted) return interruptIfExecuting(info)
    if (Date.now() >= deadline) {
      args.log(
        `v2 client shim: session ${sessionID} was admitted but started no execution within ${String(args.startWindowMs)}ms; returning without waiting`,
      )
      return
    }
    await sleep()
  }
}

export function createPromptMethods(deps: V2PromptMethodDeps): Pick<V1SessionShimSurface, "prompt" | "promptAsync"> {
  const { ctx, cache, waitPollMs, executionStartWindowMs, log } = deps
  return {
    async promptAsync(options) {
      const path = options?.path
      if (path === undefined) throw new Error("v2 client shim: promptAsync requires a session path")
      await admit(ctx, cache, sessionIDOf(path), options.body)
      return v1Success(undefined, PROMPT_ASYNC_ROUTE, 204)
    },

    async prompt(options) {
      const path = options?.path
      if (path === undefined) throw new Error("v2 client shim: prompt requires a session path")
      const sessionID = sessionIDOf(path)
      // Freeze the stamps: a host may hand back a live row the admission
      // mutates in place, and the wait compares against the pre-admission
      // values, not the post-admission row.
      const beforeRow = await ctx.session.get({ sessionID })
      const before: SessionLivenessInfo = { time: { busy: beforeRow.time.busy, idle: beforeRow.time.idle } }
      await admit(ctx, cache, sessionID, options.body)
      await waitForAdmittedExecution({
        ctx,
        sessionID,
        signal: options?.signal,
        pollMs: waitPollMs,
        before,
        log,
        startWindowMs: executionStartWindowMs,
      })
      const pairs = await ensureSessionSnapshot(ctx, cache, sessionID)
      const lastAssistant = [...pairs].reverse().find((pair) => pair.info.role === "assistant")
      return lastAssistant === undefined
        ? v1NotFound(`session ${sessionID} produced no assistant message`, PROMPT_ROUTE)
        : v1Success(lastAssistant, PROMPT_ROUTE)
    },
  }
}
