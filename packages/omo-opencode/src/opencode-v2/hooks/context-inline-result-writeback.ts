import type { V2MessageOut } from "../client/shape-codec-types"

import { rebuiltInlineResultValue, warnInlineResultRebuiltOnce } from "./media-part-codec"

// Assistant-side write-back for inline provider-executed tool results. The
// host embeds a `tool-result` part in assistant content (2.4.1
// node_modules/@opencode/ai schema/messages.d.ts AssistantMessage content
// union); the storage mirror carries it as a tool part flagged through
// `native.v2InlineToolResult` with the verbatim result in `native.v2Result`.
// Pair integrity mirrors the tool-message rule: an emitted tool-call and its
// inline result must survive together, or neither does, so the provider never
// sees a tool_use id without tool_result (nor the reverse) - the 400 guard
// from messages-transform applies in both directions.

type HookContentPart = Record<string, unknown>
type AssistantOut = Extract<V2MessageOut, { type: "assistant" }>
type AssistantOutTool = Extract<AssistantOut["content"][number], { type: "tool" }>

const INLINE_RESULT_FLAG = "v2InlineToolResult"
const INLINE_RESULT_PAYLOAD = "v2Result"

export function marksInlineResult(native: unknown): boolean {
  return (
    typeof native === "object" && native !== null && (native as Record<string, unknown>)[INLINE_RESULT_FLAG] === true
  )
}

export function hostInlineResultIds(content: ReadonlyArray<HookContentPart>): Set<string> {
  const ids = new Set<string>()
  for (const part of content) {
    if (part["type"] === "tool-result" && typeof part["id"] === "string") ids.add(part["id"])
  }
  return ids
}

export function assistantHasInlineParts(out: AssistantOut, hostInlineIds: ReadonlySet<string>): boolean {
  if (hostInlineIds.size > 0) return true
  return out.content.some((part) => part.type === "tool" && marksInlineResult(part.native))
}

export function plainAssistantContent(out: AssistantOut): HookContentPart[] {
  const content: HookContentPart[] = []
  for (const part of out.content) {
    if (part.type === "text") content.push(withMetadata(part, { type: "text", text: part.text }))
    else if (part.type === "reasoning") content.push(withMetadata(part, { type: "reasoning", text: part.text }))
    else if (part.type === "tool") content.push(toolCallHookPart(part))
  }
  return content
}

export function inlineAssistantContent(
  out: AssistantOut,
  hostInlineIds: ReadonlySet<string>,
  hostToolMessageIds: ReadonlySet<string>,
): HookContentPart[] {
  const markedIds = new Set<string>()
  for (const part of out.content) {
    if (part.type === "tool" && marksInlineResult(part.native)) markedIds.add(part.id)
  }
  const rebuiltSide = rebuiltSideIndexBy(out.content, markedIds, hostToolMessageIds)
  const content: HookContentPart[] = []
  const callIds = new Set<string>()
  const resultIds = new Set<string>()
  for (const [index, part] of out.content.entries()) {
    if (part.type === "text") {
      content.push(withMetadata(part, { type: "text", text: part.text }))
      continue
    }
    if (part.type === "reasoning") {
      content.push(withMetadata(part, { type: "reasoning", text: part.text }))
      continue
    }
    if (part.type !== "tool") continue
    if (marksInlineResult(part.native)) {
      const result = markedResultHookPart(out.id, part)
      if (result !== undefined) {
        resultIds.add(part.id)
        content.push(result)
      }
      continue
    }
    if (rebuiltSide.get(part.id) === index) {
      const rebuilt = rebuiltInlineResultValue(part.state)
      if (rebuilt !== undefined) {
        warnInlineResultRebuiltOnce(`${out.id}:${part.id}`, `message ${out.id} tool ${part.id}`)
        resultIds.add(part.id)
        content.push({ type: "tool-result", id: part.id, name: part.name, result: rebuilt })
        continue
      }
    }
    content.push(toolCallHookPart(part))
    callIds.add(part.id)
  }
  return pairedAssistantContent(content, callIds, resultIds, hostInlineIds, hostToolMessageIds)
}

// The part that renders an inline result when its native flag was stripped by
// a v1 transform: the last unmarked completed tool part of the id, but never
// one whose result also travels in a host tool message (that message stays
// the result channel and the part keeps rendering as a tool-call).
function rebuiltSideIndexBy(
  parts: AssistantOut["content"],
  markedIds: ReadonlySet<string>,
  hostToolMessageIds: ReadonlySet<string>,
): Map<string, number> {
  const byId = new Map<string, number>()
  for (const [index, part] of parts.entries()) {
    if (part.type !== "tool") continue
    if (markedIds.has(part.id) || hostToolMessageIds.has(part.id)) continue
    if (part.state.status !== "completed") continue
    byId.set(part.id, index)
  }
  return byId
}

function markedResultHookPart(messageId: string, part: AssistantOutTool): HookContentPart | undefined {
  const verbatim = part.native?.[INLINE_RESULT_PAYLOAD]
  if (verbatim !== undefined && verbatim !== null) {
    return { type: "tool-result", id: part.id, name: part.name, result: verbatim }
  }
  const rebuilt = rebuiltInlineResultValue(part.state)
  if (rebuilt === undefined) return undefined
  warnInlineResultRebuiltOnce(`${messageId}:${part.id}`, `message ${messageId} tool ${part.id}`)
  return { type: "tool-result", id: part.id, name: part.name, result: rebuilt }
}

// No orphan survives: a tool-result without a surviving tool-call is dropped,
// and a tool-call of a host-inline id whose result vanished (and that has no
// host tool message carrying the result) is dropped with it.
function pairedAssistantContent(
  content: HookContentPart[],
  callIds: ReadonlySet<string>,
  resultIds: ReadonlySet<string>,
  hostInlineIds: ReadonlySet<string>,
  hostToolMessageIds: ReadonlySet<string>,
): HookContentPart[] {
  return content.filter((part) => {
    if (part["type"] === "tool-result") return callIds.has(String(part["id"]))
    if (part["type"] === "tool-call") {
      const id = String(part["id"])
      if (!hostInlineIds.has(id) || hostToolMessageIds.has(id)) return true
      return resultIds.has(id)
    }
    return true
  })
}

function withMetadata(part: { native?: Record<string, unknown> }, base: HookContentPart): HookContentPart {
  return part.native === undefined ? base : { ...base, providerMetadata: part.native }
}

function toolCallHookPart(part: AssistantOutTool): HookContentPart {
  return withMetadata(part, {
    type: "tool-call",
    id: part.id,
    name: part.name,
    input: toolCallInputOf(part),
    providerExecuted: part.executed === true,
  })
}

function toolCallInputOf(part: AssistantOutTool): unknown {
  const input = part.state.input
  if (typeof input !== "string") return input
  try {
    return JSON.parse(input) as unknown
  } catch {
    return input
  }
}
