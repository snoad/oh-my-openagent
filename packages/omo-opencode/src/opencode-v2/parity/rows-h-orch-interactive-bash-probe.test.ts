import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { childEnvWithoutPathEntries } from "./rows-h-orch-interactive-bash-probe"
import { PARITY_ROWS } from "./rows"

// The tmux-absent probe boots a committed child entry by path (`bun run
// <file>`): generated source keyed every repo module twice on Windows
// (absolute specifier vs the repo's relative resolution) and the second
// rows.ts evaluation crashed the row in a TDZ. These pins are source pins of
// committed files, the same kind as the generated-source pins they replace;
// the real child boot stays in the parity matrix.

const CHILD_ENTRY_NAME = "rows-h-orch-interactive-bash-absent-child.ts"
const CHILD_ENTRY_PATH = join(import.meta.dir, CHILD_ENTRY_NAME)

function importSpecifiersOf(source: string): string[] {
  return [...source.matchAll(/import\s+"([^"]+)"|from\s+"([^"]+)"/g)].map((match) => match[1] ?? match[2] ?? "")
}

describe("the tmux-absent child entry", () => {
  it("keeps the IBASH-ABSENT row landed on the parity matrix", () => {
    // given
    const row = PARITY_ROWS.find((entry) => entry.id === "H-ORCH-IBASH-ABSENT")

    // when / then
    expect(row?.status, "the IBASH-ABSENT row left the landed matrix").toBe("checked")
    expect(typeof row?.check, "the IBASH-ABSENT row lost its check").toBe("function")
  })

  it("exists at the exact path the check spawns", () => {
    // given
    const source = readFileSync(CHILD_ENTRY_PATH, "utf8")
    const checksSource = readFileSync(join(import.meta.dir, "rows-h-orch-interactive-bash-checks.ts"), "utf8")

    // when / then
    expect(source, "the committed child entry is missing").not.toBe("")
    expect(
      checksSource.includes(`join(import.meta.dir, "${CHILD_ENTRY_NAME}")`),
      "the IBASH-ABSENT check stopped spawning the committed child entry",
    ).toBe(true)
  })

  it("carries no absolute import specifier", () => {
    // given
    const source = readFileSync(CHILD_ENTRY_PATH, "utf8")
    const specifiers = importSpecifiersOf(source)

    // when / then
    expect(specifiers.length, "the child entry lost its imports").toBeGreaterThanOrEqual(3)
    for (const specifier of specifiers) {
      expect(
        /^(\/|[A-Za-z]:)/.test(specifier),
        `${specifier} is an absolute import specifier; Windows keys it as a second module`,
      ).toBe(false)
    }
  })

  it("enters the parity cycle at rows.ts before the named imports", () => {
    // given
    const source = readFileSync(CHILD_ENTRY_PATH, "utf8")
    const specifiers = importSpecifiersOf(source)

    // when / then
    expect(specifiers[0], "the child entry must import ./rows first, exactly like a test file").toBe("./rows")
  })

  it("drops every casing of the path variable and sets exactly one PATH", () => {
    // given
    const saved = { ...process.env }
    process.env.PATH = "/usr/bin"
    process.env.Path = "C:\\Windows\\System32"
    try {
      // when
      const env = childEnvWithoutPathEntries()

      // then
      const pathKeys = Object.keys(env).filter((key) => key.toLowerCase() === "path")
      expect(pathKeys, "the child environ kept a second casing of the path variable").toEqual(["PATH"])
      expect(env.PATH, "the child environ lost its tmux-free search path").toBe("/nonexistent-omo-v2-ibash")
    } finally {
      for (const key of Object.keys(process.env)) {
        if (key.toLowerCase() === "path") delete process.env[key]
      }
      Object.assign(process.env, saved)
    }
  })
})
