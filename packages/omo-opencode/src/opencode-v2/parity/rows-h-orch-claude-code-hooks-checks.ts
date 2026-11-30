import { expect } from "./bun-test-shim"

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { waitForObservation, settleTurns } from "./rows-h-orch-background-checks"
import { bootToolFamilyEngine, stopToolFamilyBoot, type ToolFamilyBoot } from "./rows-h-reg-tools"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { clearClaudeHooksConfigCache, resetPluginHooksState } from "../../hooks/claude-code-hooks/config"
import { clearPluginExtendedConfigCache } from "../../hooks/claude-code-hooks/config-loader"
import {
  claudeCodeHookMarkerTimeoutDiagnostics,
  hookMarkerCommand,
  markerPath,
  type MarkerName,
} from "./rows-h-orch-claude-code-hooks-diagnostics"
import { claudeCodeHookHandlerProbe, type ClaudeCodeHookProbeDeps } from "./rows-h-orch-claude-code-hooks-handler-probe"
import type { FakeV2Context } from "./fake-v2-context"

// The real-engine check bodies of the wave-4 H-ORCH Claude Code hooks rows
// (plan task 35): the mapped hook surfaces (tool.execute.before,
// tool.execute.after, the event handler Stop half and the compaction
// handler) execute the configured Claude Code command hooks over the shim.
// rows-h-orch-claude-code-hooks.ts holds the row ledger.

const CC_SESSION = "ses_cc_hooks"

// A login shell per hook command is tens of milliseconds on a dev box but
// can take seconds on a CI runner whose /etc/profile.d scripts are heavy, so
// the four marker waits share one budget instead of the generic 4s bound,
// and every marker that landed after the old per-marker budget prints its
// real latency into the CI log.
const SHARED_MARKER_BUDGET_MS = 45_000
const SLOW_MARKER_LOG_MS = 4_000

async function waitForMarker(
  dir: string,
  name: MarkerName,
  boundMs: number,
  probe?: ClaudeCodeHookProbeDeps,
): Promise<string> {
  const started = Date.now()
  try {
    const content = await waitForObservation(
      () => {
        const path = markerPath(dir, name)
        if (!existsSync(path)) return undefined
        return readFileSync(path, "utf8")
      },
      `the ${name} hook marker`,
      boundMs,
    )
    const elapsedMs = Date.now() - started
    if (elapsedMs > SLOW_MARKER_LOG_MS) {
      console.log(`[opencode-v2] claude code hook marker ${name} landed after ${String(elapsedMs)}ms`)
    }
    return content
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // The probe is only valid inside this catch: the boot is alive and withCcHookEnvironment still holds the row cwd/env.
    const handlerFacts = probe === undefined ? [] : await claudeCodeHookHandlerProbe(dir, name, probe)
    const shellFacts = await claudeCodeHookMarkerTimeoutDiagnostics(dir, name)
    throw new Error(`${message}; ${[...handlerFacts, shellFacts].join("\n")}`)
  }
}

function writeClaudeSettings(dir: string, hooks: Record<string, unknown>): void {
  mkdirSync(join(dir, ".claude"), { recursive: true })
  writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ hooks }))
}

function hookEntry(dir: string, name: MarkerName): Record<string, unknown> {
  return { matcher: "*", hooks: [{ type: "command", command: hookMarkerCommand(dir, name) }] }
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

      // then: the four marker waits share one login shell budget
      const budgetDeadline = Date.now() + SHARED_MARKER_BUDGET_MS
      const probe = { boot, session: CC_SESSION, beforeEvent: ccBeforeEvent }
      const markerOf = (name: MarkerName): Promise<string> =>
        waitForMarker(dir, name, budgetDeadline - Date.now(), probe)
      expect(await markerOf("pre"), "the PreToolUse hook never ran").toContain("pre")
      expect(await markerOf("post"), "the PostToolUse hook never ran").toContain("post")
      expect(await markerOf("stop"), "the Stop hook never ran on the idle edge").toContain("stop")
      expect(await markerOf("compact"), "the PreCompact hook never ran").toContain("compact")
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
