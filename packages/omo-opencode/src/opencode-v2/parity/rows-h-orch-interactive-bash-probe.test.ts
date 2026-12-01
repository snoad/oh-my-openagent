import { describe, expect, it } from "bun:test"

import { PARITY_ROWS } from "./rows"
import { REPO_ROOT, ibashAbsentProbeSource } from "./rows-h-orch-interactive-bash-probe"

// The tmux-absent probe is generated source written to a temp file: on
// Windows a backslash repo root is parsed as string escapes inside the
// import specifiers, so the probe dies before its PROBE line and the
// IBASH-ABSENT row reports a missing answer instead of its tool assertions.
// These assertions pin the generated source itself; the full child-boot row
// stays in the parity matrix.

const WINDOWS_RUNNER_ROOT = "D:/a/oh-my-openagent/oh-my-openagent"

function embeddedImportSpecifiers(source: string): string[] {
  return [...source.matchAll(/import "([^"]+)"|from "([^"]+)"/g)].map((match) => match[1] ?? match[2] ?? "")
}

describe("the tmux-absent probe source", () => {
  it("keeps the IBASH-ABSENT row landed on the parity matrix", () => {
    // given
    const row = PARITY_ROWS.find((entry) => entry.id === "H-ORCH-IBASH-ABSENT")

    // when / then
    expect(row?.status, "the IBASH-ABSENT row left the landed matrix").toBe("checked")
    expect(typeof row?.check, "the IBASH-ABSENT row lost its check").toBe("function")
  })

  it("embeds no backslash so a Windows drive-letter root cannot mangle the import specifiers", () => {
    // given
    const source = ibashAbsentProbeSource()

    // when / then
    expect(source.includes("\\"), "the generated tmux-absent probe source contains a backslash").toBe(false)
  })

  it("roots every embedded absolute path at the forward-slash repo root", () => {
    // given
    const source = ibashAbsentProbeSource()
    const specifiers = embeddedImportSpecifiers(source)

    // when / then
    expect(source.includes(REPO_ROOT), "the probe source lost the normalized repo root").toBe(true)
    expect(specifiers.length, "the tmux-absent probe lost its absolute imports").toBeGreaterThanOrEqual(3)
    for (const specifier of specifiers) {
      expect(specifier.startsWith(REPO_ROOT), `${specifier} is not rooted at ${REPO_ROOT}`).toBe(true)
    }
  })

  it("roots every embedded import specifier at the synthetic Windows runner root", () => {
    // given
    const source = ibashAbsentProbeSource(WINDOWS_RUNNER_ROOT)
    const specifiers = embeddedImportSpecifiers(source)

    // when / then
    expect(source.includes("\\"), "the drive-letter probe source contains a backslash").toBe(false)
    expect(specifiers.length, "the drive-letter probe lost its absolute imports").toBeGreaterThanOrEqual(3)
    for (const specifier of specifiers) {
      expect(specifier.startsWith(WINDOWS_RUNNER_ROOT), `${specifier} is not rooted at ${WINDOWS_RUNNER_ROOT}`).toBe(
        true,
      )
    }
  })
})
