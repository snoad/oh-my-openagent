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
import { watchAdmittedExecutionAsync } from "./admission-start-watchdog"
import { waitForAdmittedExecution } from "./prompt-sync-wait"
import type { SessionLivenessInfo } from "./session-methods"
import { ensureSessionSnapshot, type SessionSnapshotCache } from "./session-snapshot-cache"
import type { V2ShimContext } from "./shim-context"
import type { V1Part } from "./shape-codec-types"
import type { V1SessionShimSurface } from "./v1-client-surface"
import { v1NotFound, v1Success } from "./v1-client-surface"

// The admission methods of the V1 client shim. Both route the
// V1 prompt body through the toV2PromptInput codec and the single raw
// admission call site (prompt-raw.ts). promptAsync returns the V1 204
// envelope once the admission is accepted and lets the detached
// admission-start watch re-wake the host when the admitted execution never
// starts. prompt is deterministic against the admission that caused it: it
// snapshots the session stamps before the admission, waits until the
// execution this admission started is observed (a busy stamp newer than the
// snapshot) and then settles (idle at or after that busy), interrupting the
// session when the caller's abort signal fires, and answers with the newest
// assistant pair built through toV1Messages. When the host starts no
// execution even after the re-wake, the wait fails loud instead of answering
// from the previous execution's snapshot; the whole synchronous wait is
// bounded by overallWaitMs so a stuck child can never hang the parent
// forever.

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
  readonly overallWaitMs: number
  readonly log: (message: string, detail?: unknown) => void
}

function sessionIDOf(path: V1PromptPath): string {
  return typeof path === "string" ? path : path.id
}

function livenessSnapshot(info: { time: { busy?: number; idle?: number } }): SessionLivenessInfo {
  // Freeze the stamps: a host may hand back a live row the admission
  // mutates in place, and the wait compares against the pre-admission
  // values, not the post-admission row.
  return { time: { busy: info.time.busy, idle: info.time.idle } }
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

const toolsDropWarnedSessions = new Set<string>()

// Test-only reset: bun runs the whole package suite in one process, so this
// module-level set survives across test files and a reused session id would
// silently suppress the warning in later suites.
export function resetToolsDropWarnedSessionsForTesting(): void {
  toolsDropWarnedSessions.clear()
}

// SessionPromptInput has no tools field, so toV2PromptInput drops the V1
// per-request tools restriction map; the admission itself proceeds and the
// restrictions survive only through the registered agent rules. The drop
// warns once per session instead of on every admission.
function warnDroppedToolsOnce(sessionID: string, body: V1PromptBody | undefined): void {
  const entries = Object.keys(body?.tools ?? {}).length
  if (entries === 0 || toolsDropWarnedSessions.has(sessionID)) return
  toolsDropWarnedSessions.add(sessionID)
  console.warn(
    `v2 client shim: v1 prompt tools map (${String(entries)} entries) has no OpenCode 2 admission equivalent; restrictions rely on registered agent rules (session ${sessionID})`,
  )
}

async function admit(
  ctx: V2ShimContext,
  cache: SessionSnapshotCache,
  sessionID: string,
  body: V1PromptBody | undefined,
): Promise<void> {
  warnDroppedToolsOnce(sessionID, body)
  const input: SessionPromptInput = toV2PromptInput({
    sessionID,
    parts: admissionParts(sessionID, body?.parts ?? []),
    ...(body?.agent === undefined ? {} : { agent: body.agent }),
  })
  cache.invalidate(sessionID)
  await admitPrompt(ctx, input)
}

export function createPromptMethods(deps: V2PromptMethodDeps): Pick<V1SessionShimSurface, "prompt" | "promptAsync"> {
  const { ctx, cache, waitPollMs, executionStartWindowMs, overallWaitMs, log } = deps
  return {
    async promptAsync(options) {
      const path = options?.path
      if (path === undefined) throw new Error("v2 client shim: promptAsync requires a session path")
      const sessionID = sessionIDOf(path)
      const before = livenessSnapshot(await ctx.session.get({ sessionID }))
      await admit(ctx, cache, sessionID, options.body)
      void watchAdmittedExecutionAsync({
        ctx,
        sessionID,
        pollMs: waitPollMs,
        before,
        startWindowMs: executionStartWindowMs,
        log,
      }).catch((error: unknown) => {
        log(`v2 client shim: admission-start watch failed for session ${sessionID}`, { error })
      })
      return v1Success(undefined, PROMPT_ASYNC_ROUTE, 204)
    },

    async prompt(options) {
      const path = options?.path
      if (path === undefined) throw new Error("v2 client shim: prompt requires a session path")
      const sessionID = sessionIDOf(path)
      const before = livenessSnapshot(await ctx.session.get({ sessionID }))
      await admit(ctx, cache, sessionID, options.body)
      await waitForAdmittedExecution({
        ctx,
        sessionID,
        signal: options?.signal,
        pollMs: waitPollMs,
        before,
        startWindowMs: executionStartWindowMs,
        overallWaitMs: overallWaitMs,
        log,
      })
      const pairs = await ensureSessionSnapshot(ctx, cache, sessionID)
      const lastAssistant = [...pairs].reverse().find((pair) => pair.info.role === "assistant")
      return lastAssistant === undefined
        ? v1NotFound(`session ${sessionID} produced no assistant message`, PROMPT_ROUTE)
        : v1Success(lastAssistant, PROMPT_ROUTE)
    },
  }
}
