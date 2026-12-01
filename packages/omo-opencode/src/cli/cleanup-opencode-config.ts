import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { applyEdits, modify } from "jsonc-parser"

import { getOpenCodeConfigDir, parseJsonc } from "../shared"
import { writeFileAtomically } from "../shared/write-file-atomically"
import { isOmoManagedTuiEntry, isServerPluginEntry } from "./doctor/checks/tui-plugin-config"

type JsonRecord = Record<string, unknown>

export type CleanupOpenCodeConfigSkipped = { readonly file: string; readonly reason: string }

export type CleanupOpenCodeConfigResult = {
  readonly changed: boolean
  readonly configDir: string
  readonly removedFrom: readonly string[]
  readonly skipped: readonly CleanupOpenCodeConfigSkipped[]
}

type FileOutcome = {
  readonly changed: boolean
  readonly removedFrom: readonly string[]
  readonly skipped: readonly CleanupOpenCodeConfigSkipped[]
}

const SERVER_CONFIG_FILES = ["opencode.jsonc", "opencode.json"] as const
const TUI_CONFIG_FILE = "tui.json"
const CLI_CONFIG_FILE = "cli.json"
const MODIFY_OPTIONS = {
  formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
  getInsertionIndex: () => 0,
}

function readJsonRecord(filePath: string): JsonRecord | null {
  try {
    const parsed = parseJsonc<unknown>(readFileSync(filePath, "utf-8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as JsonRecord
  } catch (error) {
    if (!(error instanceof Error)) throw error
  }
  return null
}

function pluginEntriesOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value === "string") return [value]
  return []
}

function cliPluginPackageName(entry: unknown): string | null {
  if (typeof entry === "string") return entry
  if (typeof entry === "object" && entry !== null && "package" in entry) {
    const pkg = entry.package
    return typeof pkg === "string" ? pkg : null
  }
  return null
}

// jsonc modify/applyEdits keeps the rest of the file (comments included)
// byte-identical; `undefined` as the next value deletes the property.
function rewriteProperty(raw: string, property: string, next: unknown): string | null {
  const edits = modify(raw, [property], next, MODIFY_OPTIONS)
  if (edits.length === 0) return null
  return applyEdits(raw, edits)
}

function cleanServerConfigFile(filePath: string, fileName: string): FileOutcome {
  const removedFrom: string[] = []
  const skipped: CleanupOpenCodeConfigSkipped[] = []
  const parsed = readJsonRecord(filePath)
  if (parsed === null) {
    return { changed: false, removedFrom, skipped: [{ file: fileName, reason: "unparseable" }] }
  }
  let current = readFileSync(filePath, "utf-8")
  let changed = false

  const pluginEntries = pluginEntriesOf(parsed.plugin)
  const keptPlugin = pluginEntries.filter((entry) => !isServerPluginEntry(entry))
  if (keptPlugin.length !== pluginEntries.length) {
    const rewritten = rewriteProperty(current, "plugin", keptPlugin.length > 0 ? keptPlugin : undefined)
    if (rewritten !== null) {
      current = rewritten
      changed = true
      removedFrom.push(`${fileName}:plugin`)
    }
  }

  const pluginsObject = parsed.plugins
  if (
    typeof pluginsObject === "object" &&
    pluginsObject !== null &&
    !Array.isArray(pluginsObject) &&
    parsed.plugins !== undefined
  ) {
    const kept: Record<string, unknown> = {}
    let removedKey = false
    for (const [key, value] of Object.entries(pluginsObject)) {
      if (isServerPluginEntry(key)) {
        removedKey = true
        continue
      }
      kept[key] = value
    }
    if (removedKey) {
      const rewritten = rewriteProperty(current, "plugins", Object.keys(kept).length > 0 ? kept : undefined)
      if (rewritten !== null) {
        current = rewritten
        changed = true
        removedFrom.push(`${fileName}:plugins`)
      }
    }
  }

  if (changed) writeFileAtomically(filePath, current)
  return { changed, removedFrom, skipped }
}

function cleanArrayConfigFile(
  filePath: string,
  fileName: string,
  property: string,
  isOurs: (entry: unknown) => boolean,
): FileOutcome {
  const removedFrom: string[] = []
  const skipped: CleanupOpenCodeConfigSkipped[] = []
  const parsed = readJsonRecord(filePath)
  if (parsed === null) {
    return { changed: false, removedFrom, skipped: [{ file: fileName, reason: "unparseable" }] }
  }
  const entries = pluginEntriesOf(parsed[property])
  const kept = entries.filter((entry) => !isOurs(entry))
  if (kept.length === entries.length) return { changed: false, removedFrom, skipped }
  const current = readFileSync(filePath, "utf-8")
  const rewritten = rewriteProperty(current, property, kept.length > 0 ? kept : undefined)
  if (rewritten === null) return { changed: false, removedFrom, skipped }
  writeFileAtomically(filePath, rewritten)
  removedFrom.push(`${fileName}:${property}`)
  return { changed: true, removedFrom, skipped }
}

function cleanCliConfigFile(filePath: string): FileOutcome {
  const removedFrom: string[] = []
  const skipped: CleanupOpenCodeConfigSkipped[] = []
  const parsed = readJsonRecord(filePath)
  if (parsed === null) {
    return { changed: false, removedFrom, skipped: [{ file: CLI_CONFIG_FILE, reason: "unparseable" }] }
  }
  const entries = pluginEntriesOf(parsed.plugins)
  const kept = entries.filter((entry) => {
    const name = cliPluginPackageName(entry)
    return name === null || !isServerPluginEntry(name)
  })
  if (kept.length === entries.length) return { changed: false, removedFrom, skipped }
  const current = readFileSync(filePath, "utf-8")
  const rewritten = rewriteProperty(current, "plugins", kept.length > 0 ? kept : undefined)
  if (rewritten === null) return { changed: false, removedFrom, skipped }
  writeFileAtomically(filePath, rewritten)
  removedFrom.push(`${CLI_CONFIG_FILE}:plugins`)
  return { changed: true, removedFrom, skipped }
}

// Removes this plugin's entries from every OpenCode config form a machine can
// carry: the legacy `plugin` array and the `plugins` object in
// opencode.json(.jsonc), the `plugin` array in tui.json, and the `plugins`
// array in the OpenCode 2 cli.json. Malformed files are skipped untouched.
export function cleanupOpenCodePluginConfigEntries(opts: { configDir?: string } = {}): CleanupOpenCodeConfigResult {
  const configDir = opts.configDir ?? getOpenCodeConfigDir({ binary: "opencode", version: null })
  const removedFrom: string[] = []
  const skipped: CleanupOpenCodeConfigSkipped[] = []
  let changed = false

  for (const fileName of SERVER_CONFIG_FILES) {
    const filePath = join(configDir, fileName)
    if (!existsSync(filePath)) continue
    const outcome = cleanServerConfigFile(filePath, fileName)
    changed = outcome.changed || changed
    removedFrom.push(...outcome.removedFrom)
    skipped.push(...outcome.skipped)
  }

  for (const target of [
    { file: TUI_CONFIG_FILE, property: "plugin", isOurs: isOmoManagedTuiEntry },
    {
      file: CLI_CONFIG_FILE,
      property: "plugins",
      isOurs: (entry: unknown) => {
        const name = cliPluginPackageName(entry)
        return name !== null && isServerPluginEntry(name)
      },
    },
  ]) {
    const filePath = join(configDir, target.file)
    if (!existsSync(filePath)) continue
    const outcome = cleanArrayConfigFile(filePath, target.file, target.property, target.isOurs)
    changed = outcome.changed || changed
    removedFrom.push(...outcome.removedFrom)
    skipped.push(...outcome.skipped)
  }

  return { changed, configDir, removedFrom, skipped }
}
