import { expect } from "./bun-test-shim"

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

import { waitForObservation, settleTurns } from "./rows-h-orch-background-checks"
import { bootToolFamilyEngine, stopToolFamilyBoot, type ToolFamilyBoot } from "./rows-h-reg-tools"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { clearClaudeHooksConfigCache, resetPluginHooksState } from "../../hooks/claude-code-hooks/config"
import { clearPluginExtendedConfigCache } from "../../hooks/claude-code-hooks/config-loader"
import type { FakeV2Context } from "./fake-v2-context"

// The real-engine check bodies of the wave-4 H-ORCH Claude Code hooks rows
// (plan task 35): the mapped hook surfaces (tool.execute.before,
// tool.execute.after, the event handler Stop half and the compaction
// handler) execute the configured Claude Code command hooks over the shim.
// rows-h-orch-claude-code-hooks.ts holds the row ledger.

const CC_SESSION = "ses_cc_hooks"

type MarkerName = "pre" | "post" | "stop" | "compact"

function markerPath(dir: string, name: MarkerName): string {
  return join(dir, `marker-cc-${name}`)
}

// The command hook runner shells every command (zsh/bash -lc on POSIX,
// cmd.exe on Windows, see execute-hook-command.ts), so the marker write uses
// only what every one of those shells carries: the echo builtin with a
// quoted, forward-slash absolute path. printf does not exist in cmd.exe and
// backslash paths would need cmd-only escaping.
function markerCommandPath(dir: string, name: MarkerName): string {
  return markerPath(dir, name).split(sep).join("/")
}

async function waitForMarker(dir: string, name: MarkerName): Promise<string> {
  return waitForObservation(() => {
    const path = markerPath(dir, name)
    if (!existsSync(path)) return undefined
    return readFileSync(path, "utf8")
  }, `the ${name} hook marker`)
}

function writeClaudeSettings(dir: string, hooks: Record<string, unknown>): void {
  mkdirSync(join(dir, ".claude"), { recursive: true })
  writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ hooks }))
}

function hookEntry(dir: string, name: MarkerName): Record<string, unknown> {
  return { matcher: "*", hooks: [{ type: "command", command: `echo ${name} >> "${markerCommandPath(dir, name)}"` }] }
}

function ccBeforeEvent(): Record<string, unknown> {
  return {
    tool: "read",
    codemode: false,
    sessionID: CC_SESSION,
    agent: "build",
    messageID: "msg_cc_hooks",
    id: "call_cc_hooks_before",
    input: { filePath: "/tmp/fake-v2/parity-file.txt" },
  }
}

function ccAfterEvent(): Record<string, unknown> {
  return {
    ...ccBeforeEvent(),
    id: "call_cc_hooks_after",
    status: "completed",
    result: { content: [{ type: "text", text: "cc hooks read body" }] },
  }
}

async function pushCcEvent(ctx: FakeV2Context, type: string): Promise<void> {
  ctx.__pushEvent({ type, data: { sessionID: CC_SESSION } })
  await settleTurns(10)
}

async function withCcHookEnvironment<T>(
  hooks: (dir: string) => Record<string, unknown>,
  job: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "omo-v2-cc-hooks-"))
  const savedCwd = process.cwd()
  const savedClaudeDir = process.env["CLAUDE_CONFIG_DIR"]
  writeClaudeSettings(dir, hooks(dir))
  process.env["CLAUDE_CONFIG_DIR"] = join(dir, ".claude")
  process.chdir(dir)
  clearClaudeHooksConfigCache()
  resetPluginHooksState()
  clearPluginExtendedConfigCache()
  try {
    return await job(dir)
  } finally {
    process.chdir(savedCwd)
    if (savedClaudeDir === undefined) delete process.env["CLAUDE_CONFIG_DIR"]
    else process.env["CLAUDE_CONFIG_DIR"] = savedClaudeDir
    clearClaudeHooksConfigCache()
    resetPluginHooksState()
    clearPluginExtendedConfigCache()
    rmSync(dir, { recursive: true, force: true })
  }
}

async function fireMappedSurfaces(boot: ToolFamilyBoot): Promise<void> {
  await boot.ctx.session.create({ id: CC_SESSION })
  await boot.ctx.__fire("tool", "execute.before", ccBeforeEvent())
  await boot.ctx.__fire("tool", "execute.after", ccAfterEvent())
  await pushCcEvent(boot.ctx, "session.idle")
  await pushCcEvent(boot.ctx, "session.compaction.started")
}

async function stopCcBoot(boot: ToolFamilyBoot): Promise<void> {
  try {
    await pushCcEvent(boot.ctx, "session.deleted")
    await settleTurns(10)
  } finally {
    await stopToolFamilyBoot(boot)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function checkClaudeCodeMappedHooksRun(): Promise<void> {
  const hooks = (dir: string): Record<string, unknown> => ({
    PreToolUse: [hookEntry(dir, "pre")],
    PostToolUse: [hookEntry(dir, "post")],
    Stop: [hookEntry(dir, "stop")],
    PreCompact: [hookEntry(dir, "compact")],
  })
  await withCcHookEnvironment(hooks, async (dir) => {
    // given: the settings file carries the four command hooks
    const boot = await bootToolFamilyEngine()
    try {
      // when: the four mapped surfaces fire through the real adapters
      await fireMappedSurfaces(boot)

      // then
      expect(await waitForMarker(dir, "pre"), "the PreToolUse hook never ran").toContain("pre")
      expect(await waitForMarker(dir, "post"), "the PostToolUse hook never ran").toContain("post")
      expect(await waitForMarker(dir, "stop"), "the Stop hook never ran on the idle edge").toContain("stop")
      expect(await waitForMarker(dir, "compact"), "the PreCompact hook never ran").toContain("compact")
    } finally {
      await stopCcBoot(boot)
    }
  })
}

async function checkClaudeCodeHooksAbsentWithoutConfig(): Promise<void> {
  await withCcHookEnvironment(
    () => ({}),
    async (dir) => {
      // given: the settings file carries no hooks
      const boot = await bootToolFamilyEngine()
      try {
        // when
        await fireMappedSurfaces(boot)
        await settleTurns(40)

        // then
        for (const name of ["pre", "post", "stop", "compact"] satisfies MarkerName[]) {
          expect(existsSync(markerPath(dir, name)), `the ${name} hook ran without a config entry`).toBe(false)
        }
      } finally {
        await stopCcBoot(boot)
      }
    },
  )
}

export { checkClaudeCodeMappedHooksRun, checkClaudeCodeHooksAbsentWithoutConfig }
