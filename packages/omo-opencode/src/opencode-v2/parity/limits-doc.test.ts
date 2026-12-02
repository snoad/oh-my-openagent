import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { describe, expect, test } from "bun:test"

import { renderOpencode2LimitsDocSection } from "../../../scripts/generate-opencode2-limits-doc"
import { V2_LIMITS } from "./v2-limits"

const BEGIN_MARKER = "<!-- opencode-2-limits:start -->"
const END_MARKER = "<!-- opencode-2-limits:end -->"
const WORKSPACE_ROOT = resolve(import.meta.dir, "../../../../..")
const DOC_PATH = resolve(WORKSPACE_ROOT, "docs/guide/opencode-2.md")

function extractMarkerSection(document: string): string | undefined {
  const beginIndex = document.indexOf(BEGIN_MARKER)
  if (beginIndex < 0) return undefined
  const endIndex = document.indexOf(END_MARKER, beginIndex + BEGIN_MARKER.length)
  if (endIndex < 0) return undefined
  if (document.indexOf(BEGIN_MARKER, beginIndex + BEGIN_MARKER.length) >= 0) return undefined
  if (document.indexOf(END_MARKER, endIndex + END_MARKER.length) >= 0) return undefined
  return document.slice(beginIndex, endIndex + END_MARKER.length)
}

// The id column is the first cell of every generated table row.
function sectionRowIds(section: string): string[] {
  const ids: string[] = []
  for (const match of section.matchAll(/^\| `([^`]+)` \|/gm)) {
    const id = match[1]
    if (id !== undefined) ids.push(id)
  }
  return ids
}

async function readMarkerSection(): Promise<string> {
  const document = await readFile(DOC_PATH, "utf8")
  const section = extractMarkerSection(document)
  if (section === undefined) {
    throw new Error(`${DOC_PATH} has no single ${BEGIN_MARKER} / ${END_MARKER} block`)
  }
  return section
}

describe("OpenCode 2 limits documentation", () => {
  test("#given the docs page #when the marker section row ids are read #then they equal the confirmed ledger ids as sets", async () => {
    // given
    const confirmedIds = V2_LIMITS.filter((limit) => limit.status === "confirmed").map((limit) => limit.id)
    const section = await readMarkerSection()
    // when
    const sectionIds = [...new Set(sectionRowIds(section))].sort()
    // then
    expect(sectionIds).toEqual([...confirmedIds].sort())
  })

  test("#given the current ledger #when the generator renders the section #then it is byte identical to the page", async () => {
    // given
    const section = await readMarkerSection()
    const expected = renderOpencode2LimitsDocSection()
    // when
    if (section !== expected) {
      // then
      throw new Error(
        [
          "docs/guide/opencode-2.md drifted from the OpenCode 2 limits ledger.",
          "Regenerate the section: bun packages/omo-opencode/scripts/generate-opencode2-limits-doc.ts",
          expected,
        ].join("\n\n"),
      )
    }
  })

  test("#given a ledger whose entries are all confirmed #when the section row ids are read #then no candidate id leaks into the page", async () => {
    // given
    const candidateIds = new Set(V2_LIMITS.filter((limit) => limit.status === "candidate").map((limit) => limit.id))
    const section = await readMarkerSection()
    const sectionIds = new Set(sectionRowIds(section))
    // when
    const leaking = [...sectionIds].filter((id) => candidateIds.has(id))
    // then
    expect(leaking).toEqual([])
  })
})
