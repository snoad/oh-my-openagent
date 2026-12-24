import type { JsonValue, SessionMessageInfo, SessionMessageNative } from "@opencode/client"

import { inlineResultContentItems } from "./media-part-codec"

// Tool-call and tool-result mirroring for the V1 message chain. The streaming
// mirror stores a tool-call input as the JSON text pendingToolContent
// produced, so a completed state must parse that text and hand the object
// back: the model has to see the arguments it sent, and an errored call must
// mirror as an error state with its host message instead of degrading to
// "[object Object]".

type AssistantEntry = Extract<SessionMessageInfo, { type: "assistant" }>
type AssistantToolContent = Extract<AssistantEntry["content"][number], { type: "tool" }>

export function mergeToolResults(entry: AssistantEntry, toolResults: Map<string, Record<string, unknown>>): void {
  for (const part of entry.content) {
    if (part.type !== "tool" || !toolResults.has(part.id)) continue
    const result = toolResults.get(part.id)
    if (result === undefined) continue
    part.state = toolResultState(part, result)
    part.time = { created: part.time.created, completed: part.time.created }
  }
}

// The text a tool-result part stands for. Every host shape collapses to its
// text content: a text result keeps its value, a content result keeps the
// text of its text items, and an error result keeps the error message so the
// V1 chain can mirror status and message truthfully.
export function toolResultText(part: Record<string, unknown>): string {
  const value = part["result"]
  if (value === null || value === undefined) return ""
  if (typeof value !== "object") return String(value)
  const record = value as Record<string, unknown>
  if (record["type"] === "content" && Array.isArray(record["value"])) return textItemsOf(record["value"])
  if (record["type"] === "error" || (!("type" in record) && "error" in record)) return errorTextOf(record)
  if (record["type"] === "text") return String(record["value"] ?? "")
  return JSON.stringify(record["value"] ?? record)
}

// Error text precedence: the payload value string, then error.message, then
// message, then the text items of content, then the JSON dump of whatever is
// left. A payload object is preferred; a payload-less error shape reads its
// own keys.
function errorTextOf(record: Record<string, unknown>): string {
  const value = record["value"]
  if (typeof value === "string") return value
  const payload = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : record
  if (typeof payload["value"] === "string") return payload["value"]
  const error = recordOf(payload["error"])
  if (error !== undefined && typeof error["message"] === "string") return error["message"]
  if (typeof payload["message"] === "string") return payload["message"]
  if (Array.isArray(payload["content"])) return textItemsOf(payload["content"])
  return JSON.stringify(payload["value"] ?? payload)
}

function textItemsOf(items: unknown[]): string {
  return items
    .filter((item): item is Record<string, unknown> => recordOf(item)?.["type"] === "text")
    .map((item) => String(item["text"] ?? ""))
    .join("\n")
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined
}

// Tool states the V1 codecs understand: the OpenCode 2.4.1 completed and
// error shapes. The error type mirrors the host payload's error.type when it
// is a string and "unknown" otherwise, and to-v1-messages reads the message
// back out of state.error.message. The completed content keeps every file
// item of the result (text items only feed the joined output), and the
// verbatim host result rides in the state metadata so the write-back can
// restore it byte-for-byte; the hook payload result arrives as parsed JSON,
// so the JsonValue cast matches the storage metadata map.
function toolResultState(tool: AssistantToolContent, result: Record<string, unknown>): AssistantToolContent["state"] {
  const value = result["result"]
  const record = recordOf(value)
  const metadata = { v2Result: value as JsonValue }
  if (isErrorResult(result, record)) {
    return {
      status: "error",
      input: readToolInput(tool.state),
      error: { type: errorTypeOf(record), message: toolResultText(result) },
      metadata,
    }
  }
  return {
    status: "completed",
    input: readToolInput(tool.state),
    content: inlineResultContentItems(value),
    metadata,
  }
}

// The stashed host result while its rendered text still matches the text the
// V1 chain produced; undefined once the chain changed it (or no stash).
export function verbatimToolResult(metadata: Record<string, unknown> | undefined, text: string): unknown {
  const stash = metadata?.["v2Result"]
  if (stash === undefined || stash === null) return undefined
  return toolResultText({ result: stash }) === text ? stash : undefined
}

function isErrorResult(result: Record<string, unknown>, record: Record<string, unknown> | undefined): boolean {
  if (result["resultType"] === "error") return true
  if (record === undefined) return false
  if (record["type"] === "error") return true
  return !("type" in record) && "error" in record
}

function errorTypeOf(record: Record<string, unknown> | undefined): string {
  const error = recordOf(record?.["value"]) ?? record
  const type = recordOf(error?.["error"])?.["type"]
  return typeof type === "string" ? type : "unknown"
}

// The streaming state carries the input as JSON text, so the completed or
// error state must parse it back into the object the model sent; anything
// else (including a failed parse) mirrors as an empty object.
function readToolInput(state: AssistantToolContent["state"]): SessionMessageNative {
  const input = "input" in state ? state.input : undefined
  if (typeof input === "object" && input !== null && !Array.isArray(input)) return input as SessionMessageNative
  if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as SessionMessageNative
      }
    } catch {
      return {}
    }
  }
  return {}
}
