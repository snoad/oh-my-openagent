#!/usr/bin/env bun
// Generates the OpenCode 2 limits table section of docs/guide/opencode-2.md
// from the parity ledger export (V2_LIMITS in src/opencode-v2/parity/v2-limits.ts).
//
// The section between the two markers is written only by this generator and is
// never hand-edited; src/opencode-v2/parity/limits-doc.test.ts pins the page to
// the ledger byte for byte.
//
// Usage: bun run packages/omo-opencode/scripts/generate-opencode2-limits-doc.ts

import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

import type { IsRow } from "../src/opencode-v2/parity/rows"
import { V2_LIMITS, type V2Limit } from "../src/opencode-v2/parity/v2-limits"

const BEGIN_MARKER = "<!-- opencode-2-limits:start -->"
const END_MARKER = "<!-- opencode-2-limits:end -->"
const DOC_URL = new URL("../../../docs/guide/opencode-2.md", import.meta.url)

// Short, user-facing area names for the ledger's IS ids (the plan's ideal-state
// table defines them). IS-13 is the ledger-owning invariant the ledger law
// attaches to every limit, so it names no capability area and stays out of the
// Areas column.
const AREA_LABELS: Record<IsRow, string> = {
  "IS-1": "loading",
  "IS-2": "agents",
  "IS-3": "tools",
  "IS-4": "hooks and commands",
  "IS-5": "configuration",
  "IS-6": "MCP servers",
  "IS-7": "skills",
  "IS-8": "orchestration",
  "IS-9": "TUI",
  "IS-10": "doctor and CLI",
  "IS-11": "OpenCode 1.x behavior",
  "IS-12": "source layout",
  "IS-13": "parity ledger",
  "IS-14": "QA automation",
  "IS-15": "floor notice",
  "IS-16": "repo checks",
  "IS-17": "reload and isolation",
}

function areaCell(limit: V2Limit): string {
  return limit.is
    .filter((id) => id !== "IS-13")
    .map((id) => AREA_LABELS[id])
    .join(", ")
}

function assertMarkdownCell(value: string, what: string): void {
  if (value.length === 0 || /[\n\r`|]/.test(value)) {
    throw new Error(`OpenCode 2 limits doc: ${what} must be a non-empty single line without backticks or pipes`)
  }
}

export function renderOpencode2LimitsDocSection(): string {
  const confirmed = V2_LIMITS.filter((limit) => limit.status === "confirmed")
  if (confirmed.length === 0) {
    throw new Error("OpenCode 2 limits doc: the ledger holds no confirmed limit")
  }
  const rows = confirmed.map((limit) => {
    assertMarkdownCell(limit.id, `the id ${limit.id}`)
    assertMarkdownCell(limit.reason, `the reason of ${limit.id}`)
    return `| \`${limit.id}\` | ${areaCell(limit)} | ${limit.reason} |`
  })
  return [
    BEGIN_MARKER,
    "| Limit | Areas | What happens on OpenCode 2 |",
    "|-------|-------|----------------------------|",
    ...rows,
    END_MARKER,
  ].join("\n")
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  const docPath = fileURLToPath(DOC_URL)
  const document = readFileSync(docPath, "utf8")
  const begin = document.indexOf(BEGIN_MARKER)
  const end = document.indexOf(END_MARKER)
  if (begin < 0 || end < begin) {
    throw new Error(`${docPath} has no ${BEGIN_MARKER} / ${END_MARKER} block`)
  }
  const updated = document.slice(0, begin) + renderOpencode2LimitsDocSection() + document.slice(end + END_MARKER.length)
  writeFileSync(docPath, updated)
  console.log(`wrote ${docPath}`)
}
