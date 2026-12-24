import type { V2ToolStateOut, V2UserFileAttachment } from "../client/shape-codec-types"

// Media part <-> storage file mapping for the OpenCode 2 context round trip.
// The hook payload carries user attachments as `media` content parts whose
// source is bytes | base64 | url | ref (2.4.1 node_modules/@opencode/ai
// schema/messages.d.ts UserMessage content union); the storage shape carries
// them as V2UserFileAttachment files (inline base64 or uri). `ref` sources
// have no V1 representation and drop with a metadata-only log: mime, size and
// source type only, never the media bytes.

type HookContentPart = Record<string, unknown>

export type StorageUserFile = V2UserFileAttachment

type MediaSource = {
  type?: unknown
  data?: unknown
  mediaType?: unknown
  url?: unknown
}

const warnedMediaKeys = new Set<string>()

// The context hook fires on every request, so each drop logs once per
// session per message id (the caller composes that key).
function warnMediaOnce(key: string, detail: string): void {
  if (warnedMediaKeys.has(key)) return
  warnedMediaKeys.add(key)
  console.warn(`[opencode-v2] media part dropped without a storage representation: ${detail}`)
}

function mediaRecordOf(part: HookContentPart): Record<string, unknown> | undefined {
  const media = part["media"]
  return typeof media === "object" && media !== null ? (media as Record<string, unknown>) : undefined
}

function mediaSourceOf(media: Record<string, unknown>): MediaSource | undefined {
  const source = media["source"]
  return typeof source === "object" && source !== null ? (source as MediaSource) : undefined
}

function mediaTypeOf(source: MediaSource): string {
  return typeof source.mediaType === "string" ? source.mediaType : ""
}

function fileNameOf(part: HookContentPart): string | undefined {
  return typeof part["filename"] === "string" ? part["filename"] : undefined
}

function withName(file: StorageUserFile, name: string | undefined): StorageUserFile {
  return name === undefined ? file : { ...file, name }
}

function dropDetail(source: MediaSource): string {
  const size = typeof source.data === "string" ? ` size=${source.data.length}` : ""
  return `source=${String(source.type ?? "unknown")} mediaType=${mediaTypeOf(source) || "unknown"}${size}`
}

// Hook payload content parts -> storage files. url and base64 (and bytes,
// base64-encoded on the fly) map through; ref and unknown sources drop with
// the once-per-session-per-message metadata log.
export function hookMediaFileAttachments(parts: ReadonlyArray<HookContentPart>, dropLogKey: string): StorageUserFile[] {
  const files: StorageUserFile[] = []
  for (const part of parts) {
    if (part["type"] !== "media") continue
    const media = mediaRecordOf(part)
    const source = media === undefined ? undefined : mediaSourceOf(media)
    const filename = fileNameOf(part)
    if (source === undefined) continue
    if (source.type === "url" && typeof source.url === "string") {
      files.push(withName({ data: "", mime: mediaTypeOf(source), source: { type: "uri", uri: source.url } }, filename))
      continue
    }
    if (source.type === "base64" && typeof source.data === "string") {
      files.push(withName({ data: source.data, mime: mediaTypeOf(source), source: { type: "inline" } }, filename))
      continue
    }
    if (source.type === "bytes" && source.data instanceof Uint8Array) {
      const data = Buffer.from(source.data).toString("base64")
      files.push(withName({ data, mime: mediaTypeOf(source), source: { type: "inline" } }, filename))
      continue
    }
    warnMediaOnce(dropLogKey, dropDetail(source))
  }
  return files
}

// Storage file -> hook payload media part. An inline file with empty data is
// a metadata-only stub: skipped with the metadata log so the model never
// receives an empty attachment (the bytes themselves are never logged).
export function hookMediaPartFromFile(file: StorageUserFile, skipLogKey: string): HookContentPart | undefined {
  if (file.source.type === "uri") {
    return { type: "media", media: { source: { type: "url", url: file.source.uri, mediaType: file.mime } } }
  }
  if (file.data.length === 0) {
    warnMediaOnce(skipLogKey, `source=inline mediaType=${file.mime || "unknown"} empty inline data`)
    return undefined
  }
  return { type: "media", media: { source: { type: "base64", data: file.data, mediaType: file.mime } } }
}

const DATA_URL_PREFIX = "data:"
const BASE64_SUFFIX = ";base64"

// Storage inline file -> V1 data url. Never returns the empty string, even
// for empty data, so a data url stays recognizable across the round trip.
export function inlineFileDataUrl(file: { data: string; mime: string }): string {
  return `${DATA_URL_PREFIX}${file.mime}${BASE64_SUFFIX},${file.data}`
}

// V1 data url -> storage inline file fields; undefined for every other url.
export function inlineFileFromDataUrl(url: string): { data: string; mime: string } | undefined {
  if (!url.startsWith(DATA_URL_PREFIX)) return undefined
  const payload = url.slice(DATA_URL_PREFIX.length)
  const separator = payload.indexOf(",")
  if (separator === -1) return undefined
  const header = payload.slice(0, separator)
  const data = payload.slice(separator + 1)
  const mime = header.endsWith(BASE64_SUFFIX) ? header.slice(0, -BASE64_SUFFIX.length) : header
  return { data, mime }
}

export type InlineResultContentItem =
  { type: "text"; text: string } | { type: "file"; uri: string; mime: string; name?: string }

const warnedRebuiltKeys = new Set<string>()

// A v1 transform rebuilt an inline tool-result part (state text only, native
// dropped), so the verbatim payload is gone. Logs once per key, metadata
// only: message id, tool id, never the result bytes.
export function warnInlineResultRebuiltOnce(key: string, detail: string): void {
  if (warnedRebuiltKeys.has(key)) return
  warnedRebuiltKeys.add(key)
  console.warn(`[opencode-v2] inline tool result rebuilt from tool state without native payload: ${detail}`)
}

// Hook tool-result `result` union -> storage completed-state content items.
// Every unknown shape renders as text instead of throwing; nothing is lost
// to a crash and the item shapes stay inside ToolContent. The completed
// state requires at least one item, so an empty result renders as empty text.
export function inlineResultContentItems(result: unknown): [InlineResultContentItem, ...InlineResultContentItem[]] {
  const items = collectInlineResultItems(result)
  return items.length === 0
    ? [{ type: "text", text: "" }]
    : (items as [InlineResultContentItem, ...InlineResultContentItem[]])
}

function collectInlineResultItems(result: unknown): InlineResultContentItem[] {
  if (result === null || result === undefined) return []
  if (typeof result !== "object") return [{ type: "text", text: JSON.stringify(result) }]
  const record = result as Record<string, unknown>
  if (record["type"] === "content" && Array.isArray(record["value"])) {
    return record["value"].flatMap((item) => inlineResultItemOf(item))
  }
  if (record["type"] === "text") return [{ type: "text", text: String(record["value"] ?? "") }]
  if (record["type"] === "json") return [{ type: "text", text: JSON.stringify(record["value"]) }]
  if (record["type"] === "error") return [{ type: "text", text: String(record["value"] ?? "") }]
  return [{ type: "text", text: JSON.stringify(record["value"] ?? record) }]
}

function inlineResultItemOf(item: unknown): InlineResultContentItem[] {
  if (item === null || typeof item !== "object") return [{ type: "text", text: JSON.stringify(item) }]
  const record = item as Record<string, unknown>
  if (record["type"] === "text") return [{ type: "text", text: String(record["text"] ?? "") }]
  if (record["type"] === "file") {
    const name = record["name"]
    return [
      {
        type: "file",
        uri: String(record["uri"] ?? ""),
        mime: String(record["mime"] ?? ""),
        ...(typeof name === "string" && name.length > 0 ? { name } : {}),
      },
    ]
  }
  return [{ type: "text", text: JSON.stringify(record) }]
}

// Fallback result payload for an inline tool-result whose native marker was
// stripped by a v1 transform: rebuilt from the completed tool state's content
// (text items, then file items). Non-completed states have no result to rebuild.
export function rebuiltInlineResultValue(
  state: V2ToolStateOut,
): { type: "content"; value: InlineResultContentItem[] } | undefined {
  if (state.status !== "completed") return undefined
  return { type: "content", value: state.content.flatMap((item) => inlineResultItemOf(item)) }
}
