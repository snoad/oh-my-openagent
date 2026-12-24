import { fromV1Message } from "../client/from-v1-message"
import type { V2MessageOut } from "../client/shape-codec-types"
import type { V1MessageWithParts } from "../client/shape-codec-types"

import { toolResultText, verbatimToolResult } from "./context-tool-result-mirror"
import {
  assistantHasInlineParts,
  hostInlineResultIds,
  inlineAssistantContent,
  marksInlineResult,
  plainAssistantContent,
} from "./context-inline-result-writeback"
import type { V2HookContextEvent, V2HookMessage } from "./context-message-codec"
import { hookMediaPartFromFile, rebuiltInlineResultValue } from "./media-part-codec"

// Id-keyed write-back of the V1 messages-transform output onto the OpenCode 2
// context payload. The upstream bug class this module exists
// for: an index-based write-back moved an assistant's reasoning and tool-call
// parts into the tool message and every provider rejected the request
// (issues #9389, PR #9391). Keying follows the recorded host payload
// (hook-context-b.json): message id for user/assistant messages, toolCallId
// for the idless tool message, never an array position. Added messages keep
// their V1 position; host messages never move.

type AssistantOut = Extract<V2MessageOut, { type: "assistant" }>
type AssistantOutTool = Extract<AssistantOut["content"][number], { type: "tool" }>
type UserOut = Extract<V2MessageOut, { type: "user" }>

export function writeBackMessages(event: V2HookContextEvent, v1Messages: V1MessageWithParts[]): void {
  const outMessages = v1Messages.map((message) => fromV1Message(message))
  const outById = new Map<string, V2MessageOut>()
  const toolCallOwner = new Map<string, string>()
  for (const message of outMessages) {
    outById.set(message.id, message)
    if (message.type !== "assistant") continue
    for (const part of message.content) {
      // Inline result parts are results, not calls: they never anchor a
      // tool message, so filtering their call drops the message with it.
      if (part.type === "tool" && !marksInlineResult(part.native)) toolCallOwner.set(part.id, message.id)
    }
  }
  const consumedIds = new Set<string>()
  const toolMessageIds = hostToolMessageIds(event)
  // Reverse walk so filtered messages splice out without shifting the keys of
  // the messages still to visit; keys, not positions, drive every decision.
  for (let index = event.messages.length - 1; index >= 0; index -= 1) {
    const message = event.messages[index]
    if (message === undefined) continue
    if (!rewriteMessage(message, outById, toolCallOwner, consumedIds, toolMessageIds)) event.messages.splice(index, 1)
  }
  insertAddedMessages(event, outMessages, consumedIds)
}

// Result ids carried by the host's idless tool messages; an id present here
// has a result channel outside assistant content, so its call survives even
// when the inline marker did not.
function hostToolMessageIds(event: V2HookContextEvent): Set<string> {
  const ids = new Set<string>()
  for (const message of event.messages) {
    if (typeof message.id === "string") continue
    for (const part of message.content) {
      if (part["type"] === "tool-result" && typeof part["id"] === "string") ids.add(part["id"])
    }
  }
  return ids
}

// Added messages (no host counterpart) take the position they have in
// the V1 output: each one goes immediately before the host message that
// owns the nearest later output message present in the host payload;
// the rest are appended at the end in output order. Host messages are
// never moved, so a tool message stays right after its assistant.
function insertAddedMessages(event: V2HookContextEvent, outMessages: V2MessageOut[], consumedIds: Set<string>): void {
  const pending: V2MessageOut[] = []
  for (const message of outMessages) {
    if (!consumedIds.has(message.id)) {
      pending.push(message)
      continue
    }
    if (pending.length === 0) continue
    const anchor =
      typeof message.id === "string" ? event.messages.findIndex((candidate) => candidate.id === message.id) : -1
    event.messages.splice(anchor < 0 ? event.messages.length : anchor, 0, ...pending.map(appendedHookMessage))
    pending.length = 0
  }
  for (const message of pending) event.messages.push(appendedHookMessage(message))
}

function rewriteMessage(
  message: V2HookMessage,
  outById: Map<string, V2MessageOut>,
  toolCallOwner: Map<string, string>,
  consumedIds: Set<string>,
  toolMessageIds: ReadonlySet<string>,
): boolean {
  const id = message.id
  if (typeof id === "string") {
    const out = outById.get(id)
    if (out === undefined) return false
    consumedIds.add(id)
    message.content =
      out.type === "assistant"
        ? assistantHookContent(out, hostInlineResultIds(message.content), toolMessageIds)
        : userHookContent(out)
    return true
  }
  return rewriteToolMessage(message, outById, toolCallOwner, consumedIds)
}

// A tool message survives only while every tool-result it carries still has
// an owning assistant tool part in the V1 output; a filtered owner removes
// the orphaned message with it.
function rewriteToolMessage(
  message: V2HookMessage,
  outById: Map<string, V2MessageOut>,
  toolCallOwner: Map<string, string>,
  consumedIds: Set<string>,
): boolean {
  const rebuilt: Array<Record<string, unknown>> = []
  for (const part of message.content) {
    const callId = part["type"] === "tool-result" && typeof part["id"] === "string" ? part["id"] : undefined
    if (callId === undefined) {
      rebuilt.push(part)
      continue
    }
    const ownerId = toolCallOwner.get(callId)
    const owner = ownerId === undefined ? undefined : outById.get(ownerId)
    if (owner === undefined || owner.type !== "assistant") return false
    consumedIds.add(owner.id)
    const toolPart = owner.content.find(
      (candidate): candidate is AssistantOutTool => candidate.type === "tool" && candidate.id === callId,
    )
    const next = toolPart === undefined ? undefined : toolResultHookPart(part, toolPart)
    rebuilt.push(next ?? part)
  }
  message.content = rebuilt
  return true
}

// Only a result whose text the V1 chain changed is written back; an unchanged
// one keeps the host's own part, multi-item content, files and error payloads
// included. A still-streaming V1 tool state never rewrites anything. A
// changed completed result is rebuilt as content: the changed text plus the
// file items the state carried through attachments.
function toolResultHookPart(
  original: Record<string, unknown>,
  toolPart: AssistantOutTool,
): Record<string, unknown> | undefined {
  const state = toolPart.state
  if (state.status === "completed") {
    const text = firstTextOf(state.content)
    const verbatim = verbatimToolResult(state.metadata, text)
    if (verbatim !== undefined) return { ...original, result: verbatim }
    if (text === toolResultText(original)) return undefined
    const rebuilt = rebuiltInlineResultValue(state)
    return rebuilt === undefined ? undefined : { ...original, result: rebuilt }
  }
  if (state.status === "error") {
    const message = state.error.message
    const verbatim = verbatimToolResult(state.metadata, message)
    if (verbatim !== undefined) return { ...original, result: verbatim }
    return message === toolResultText(original) ? undefined : { ...original, result: { type: "error", value: message } }
  }
  return undefined
}

function firstTextOf(content: ReadonlyArray<{ type: string; text?: string }>): string {
  return content
    .filter((item) => item.type === "text")
    .map((item) => item.text ?? "")
    .join("\n")
}

function userHookContent(out: UserOut): Array<Record<string, unknown>> {
  const content: Array<Record<string, unknown>> = [{ type: "text", text: out.text }]
  for (const [index, file] of out.files.entries()) {
    const media = hookMediaPartFromFile(file, `${out.id}:file:${index}`)
    if (media !== undefined) content.push(media)
  }
  return content
}

const NO_INLINE_IDS: ReadonlySet<string> = new Set()

function assistantHookContent(
  out: AssistantOut,
  hostInlineIds: ReadonlySet<string>,
  toolMessageIds: ReadonlySet<string>,
): Array<Record<string, unknown>> {
  if (!assistantHasInlineParts(out, hostInlineIds)) return plainAssistantContent(out)
  return inlineAssistantContent(out, hostInlineIds, toolMessageIds)
}

function appendedHookMessage(message: V2MessageOut): V2HookMessage {
  return message.type === "assistant"
    ? { id: message.id, role: "assistant", content: assistantHookContent(message, NO_INLINE_IDS, NO_INLINE_IDS) }
    : { id: message.id, role: "user", content: userHookContent(message) }
}
