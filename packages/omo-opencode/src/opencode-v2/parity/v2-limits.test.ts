import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "bun:test"

import { LANDED_WAVES } from "./lan"
import { V2_LIMITS, type V2Limit } from "./v2-limits"

function pluginDistRoot(): string {
  const packageJsonPath = Bun.resolveSync("@opencode/plugin/package.json", import.meta.dir)
  return join(packageJsonPath, "..", "dist")
}

// A confirmed limit must point at a real declaration inside the pinned
// @opencode/plugin dist: `<d.ts path>#<member or line range>`. Free strings are
// rejected because neither the file nor the member resolves.
function resolveApiEvidence(limit: V2Limit): void {
  // given
  const evidence = limit.apiEvidence ?? ""
  const hashIndex = evidence.indexOf("#")

  // when / then
  expect(hashIndex, `${limit.id} apiEvidence must be <d.ts path>#<member or line range>`).toBeGreaterThan(0)
  const relativePath = evidence.slice(0, hashIndex)
  const fragment = evidence.slice(hashIndex + 1)
  expect(
    relativePath.endsWith(".d.ts"),
    `${limit.id} apiEvidence path must be a .d.ts file under @opencode/plugin/dist`,
  ).toBe(true)
  expect(fragment.length, `${limit.id} apiEvidence has an empty member or line range`).toBeGreaterThan(0)
  const absolutePath = join(pluginDistRoot(), relativePath)
  expect(existsSync(absolutePath), `${limit.id} apiEvidence does not resolve under @opencode/plugin/dist`).toBe(true)
  const content = readFileSync(absolutePath, "utf8")
  const lineRange = fragment.match(/^L?(\d+)(?:-L?(\d+))?$/)
  if (lineRange) {
    const start = Number(lineRange[1])
    const end = lineRange[2] === undefined ? start : Number(lineRange[2])
    const lineCount = content.split("\n").length
    expect(
      start >= 1 && end >= start && end <= lineCount,
      `${limit.id} apiEvidence line range is outside ${relativePath}`,
    ).toBe(true)
    return
  }
  expect(content.includes(fragment), `${limit.id} apiEvidence member is not declared in ${relativePath}`).toBe(true)
}

function repoRoot(): string {
  let dir = import.meta.dir
  for (;;) {
    const manifestPath = join(dir, "package.json")
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>
      if (manifest["name"] === "oh-my-opencode") return dir
    }
    const parent = join(dir, "..")
    if (parent === dir) throw new Error("no oh-my-opencode package.json above the parity tests")
    dir = parent
  }
}

// A confirmed verification limit (VL-*) must point at real lines of a
// repo-relative file: `<path>#L<start>[-L<end>]`, whose cited lines carry the
// ubuntu- runner. Free strings and unrelated declarations are rejected.
function resolveCiEvidence(limit: V2Limit): void {
  // given
  const evidence = limit.ciEvidence ?? ""
  const hashIndex = evidence.indexOf("#")

  // when / then
  expect(hashIndex, `${limit.id} ciEvidence must be <repo-relative path>#L<start>[-L<end>]`).toBeGreaterThan(0)
  const relativePath = evidence.slice(0, hashIndex)
  const fragment = evidence.slice(hashIndex + 1)
  expect(relativePath.startsWith("/"), `${limit.id} ciEvidence path must be repo-relative (no leading slash)`).toBe(
    false,
  )
  expect(relativePath.includes(".."), `${limit.id} ciEvidence path must stay inside the repository (no ..)`).toBe(false)
  const lineRange = /^L(\d+)(?:-L(\d+))?$/.exec(fragment)
  if (lineRange === null) throw new Error(`${limit.id} ciEvidence fragment must be L<start> or L<start>-L<end>`)
  const absolutePath = join(repoRoot(), relativePath)
  expect(existsSync(absolutePath), `${limit.id} ciEvidence does not resolve under the repository root`).toBe(true)
  const lines = readFileSync(absolutePath, "utf8").split("\n")
  const start = Number(lineRange[1])
  const end = lineRange[2] === undefined ? start : Number(lineRange[2])
  expect(
    start >= 1 && end >= start && end <= lines.length,
    `${limit.id} ciEvidence line range is outside ${relativePath}`,
  ).toBe(true)
  const cited = lines.slice(start - 1, end).join("\n")
  expect(/runs-on:\s*ubuntu-/.test(cited), `${limit.id} ciEvidence lines must carry the ubuntu- runner`).toBe(true)
}

describe("OpenCode 2 limits ledger", () => {
  it("resolves every confirmed limit against the pinned plugin dist with a passing graceful check", async () => {
    // given
    const confirmed = V2_LIMITS.filter((limit) => limit.status === "confirmed")

    // when / then
    for (const limit of confirmed) {
      if (limit.id.startsWith("VL-")) {
        expect(limit.ciEvidence, `${limit.id} is a confirmed verification limit without ciEvidence`).toBeDefined()
        expect(limit.apiEvidence, `${limit.id} is a verification limit and must not carry apiEvidence`).toBeUndefined()
        resolveCiEvidence(limit)
      } else {
        expect(limit.apiEvidence, `${limit.id} is confirmed without apiEvidence`).toBeDefined()
        resolveApiEvidence(limit)
      }
      expect(typeof limit.gracefulCheck, `${limit.id} is confirmed without a graceful check`).toBe("function")
      await limit.gracefulCheck?.()
    }
  })

  it("maps every limit to at least one IS", () => {
    // given / when / then
    for (const limit of V2_LIMITS) {
      expect(limit.is.length, `${limit.id} maps to no IS`).toBeGreaterThan(0)
    }
  })

  it("allows the limit path only for limits mapped to IS-4, IS-9 or IS-13", () => {
    // given
    const limitAllowedIs = new Set<string>(["IS-4", "IS-9", "IS-13"])

    // when / then
    for (const limit of V2_LIMITS) {
      const mappedToAllowed = limit.is.some((isId) => limitAllowedIs.has(isId))
      expect(mappedToAllowed, `${limit.id} uses the limit path outside IS-4, IS-9 and IS-13`).toBe(true)
    }
  })

  it("keeps candidate limits only while waves are still landing", () => {
    // given
    const candidates = V2_LIMITS.filter((limit) => limit.status === "candidate")

    // when / then
    if (LANDED_WAVES >= 6) {
      expect(
        candidates.map((limit) => limit.id),
        "candidate limits remain after the final wave",
      ).toEqual([])
      return
    }
    for (const limit of candidates) {
      expect(LANDED_WAVES < 6, `${limit.id} is still candidate after wave 6`).toBe(true)
    }
  })

  it("confirms only seeded limit ids and the three reported gaps of waves 2 to 4", () => {
    // given
    const taskFiveSeeds = Array.from({ length: 20 }, (_, index) => `LIM-${index + 1}`).filter((id) => id !== "LIM-10")
    // LIM-21, LIM-22 and LIM-23 were not seeded in the initial ledger: waves 2 to 4 added
    // them as newly discovered gaps and reported them to the owner
    // (decisions.md, open product questions). They stay lawful so the set
    // matches the ledger; any other new id is BLOCKED.
    const lawful = new Set<string>([...taskFiveSeeds, "VL-1", "LIM-21", "LIM-22", "LIM-23"])

    // when / then
    for (const limit of V2_LIMITS) {
      expect(
        lawful.has(limit.id),
        `${limit.id} is not a seeded limit id (a newly discovered gap is BLOCKED, never a new limit id)`,
      ).toBe(true)
    }
  })
})
