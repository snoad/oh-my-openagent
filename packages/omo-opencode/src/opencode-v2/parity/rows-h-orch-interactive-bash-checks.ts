import { expect } from "./bun-test-shim"

import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { unsafeCast, settleTurns } from "./rows-h-orch-background-checks"
import { bootToolFamilyEngine, stopToolFamilyBoot, type ToolFamilyBoot } from "./rows-h-reg-tools"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { spawn } from "../../shared/bun-spawn-shim"
import { isInteractiveBashEnabled } from "../../interactive-bash-availability"
import { createSessionPollingController } from "../../features/tmux-subagent/polling"
import type { TrackedSession } from "../../features/tmux-subagent/types"
import type { TmuxConfig } from "../../plugin/types"
import { createV2ClientShim } from "../client/v2-client-shim"
import type { FakeV2Context } from "./fake-v2-context"

// The absolute worktree root the subprocess probe imports the row harness
// through: a mkdtemp script cannot resolve the workspace by walking up.
const REPO_ABS = join(import.meta.dir, "..", "..", "..", "..", "..")

// The real-engine check bodies of the wave-4 H-ORCH interactive bash rows
// (plan task 35). The availability gate follows the tmux binary, so the
// lifecycle row asserts the side of the contract its environment carries.
// rows-h-orch-interactive-bash.ts holds the row ledger.

const IBASH_SESSION = "ses_ibash_probe"
const TMUX_SESSION_NAME = "omo-v2-ibash-row"

type ExecutableTool = { execute: (args: Record<string, unknown>, ctx: unknown) => Promise<string> }

function engineToolOf(boot: ToolFamilyBoot, name: string): ExecutableTool {
  const tools = unsafeCast<Readonly<Record<string, ExecutableTool | undefined>>>(boot.runtime.engine.tool ?? {})
  const definition = tools[name]
  expect(definition, `the engine carried no ${name} tool`).toBeDefined()
  return definition as ExecutableTool
}

function toolCtxOf(ctx: FakeV2Context): Record<string, unknown> {
  return {
    sessionID: IBASH_SESSION,
    messageID: "msg_ibash",
    agent: "sisyphus",
    directory: ctx.location.directory,
    worktree: ctx.location.directory,
    abort: new AbortController().signal,
    metadata: () => {},
    ask: async () => {},
  }
}

async function engineHasInteractiveBash(boot: ToolFamilyBoot): Promise<boolean> {
  const tools = await boot.ctx.tool.list()
  return tools.some((tool) => tool.id === "interactive_bash")
}

async function killTmuxSession(name: string): Promise<void> {
  const proc = spawn(["tmux", "kill-session", "-t", name], { stdout: "ignore", stderr: "ignore" })
  await proc.exited
}

async function runInteractiveBash(tmuxCommand: string, boot: ToolFamilyBoot): Promise<string> {
  return engineToolOf(boot, "interactive_bash").execute({ tmux_command: tmuxCommand }, toolCtxOf(boot.ctx))
}

async function checkInteractiveBashToolLifecycle(): Promise<void> {
  if (!isInteractiveBashEnabled()) {
    const boot = await bootToolFamilyEngine()
    try {
      const ids = new Set((await boot.ctx.tool.list()).map((tool) => tool.id))
      expect(ids.has("interactive_bash"), "interactive_bash registered without tmux").toBe(false)
      expect(ids.has("grep") && ids.has("task"), "the plugin lost grep or task without tmux").toBe(true)
    } finally {
      await stopToolFamilyBoot(boot)
    }
    return
  }

  // given: with tmux resolved the tool registers on the booted engine
  const boot = await bootToolFamilyEngine()
  try {
    expect(await engineHasInteractiveBash(boot), "interactive_bash missing with tmux on PATH").toBe(true)

    // when: the tool drives a real tmux session lifecycle
    const create = await runInteractiveBash(`new-session -d -s ${TMUX_SESSION_NAME}`, boot)
    const list = await runInteractiveBash(`list-sessions -F '#{session_name}'`, boot)
    const kill = await runInteractiveBash(`kill-session -t ${TMUX_SESSION_NAME}`, boot)

    // then
    expect(create.toLowerCase(), "interactive_bash failed to create the probe session").not.toContain("error")
    expect(list, "the created tmux session is not listed by the tool").toContain(TMUX_SESSION_NAME)
    expect(kill.toLowerCase(), "interactive_bash failed to kill the probe session").not.toContain("error")
  } finally {
    await killTmuxSession(TMUX_SESSION_NAME)
    await stopToolFamilyBoot(boot)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function checkPollingReadsSessionThroughShim(): Promise<void> {
  // given
  const boot = await bootToolFamilyEngine()
  try {
    await boot.ctx.session.create({ id: IBASH_SESSION, title: "tmux subagent parity probe" })
    const sessions = new Map<string, TrackedSession>()
    const now = Date.now()
    sessions.set(IBASH_SESSION, {
      sessionId: IBASH_SESSION,
      paneId: "%0",
      description: "parity polling probe",
      attachActivated: false,
      createdAt: new Date(now - 60_000),
      lastSeenAt: new Date(now),
      closePending: false,
      closeRetryCount: 0,
      lastMessageCount: 2,
      stableIdlePolls: 0,
    })
    const controller = createSessionPollingController({
      client: unsafeCast<Parameters<typeof createSessionPollingController>[0]["client"]>(createV2ClientShim(boot.ctx)),
      tmuxConfig: unsafeCast<TmuxConfig>({ enabled: true }),
      directory: boot.ctx.location.directory,
      serverUrl: "http://127.0.0.1:1",
      sourcePaneId: undefined,
      sessions,
    })

    // when: one poll over the idle tracked session reads the session status
    // and messages through the shim; the count mismatch resets stability so
    // the close path never fires
    await controller.pollSessions()
    await settleTurns(20)

    // then
    const shimReads = boot.ctx.__calls.filter((call) => call.op === "session.messages" || call.op === "session.context")
    expect(shimReads.length, "the tmux-subagent poll never read the session through the shim").toBeGreaterThan(0)
    expect(sessions.has(IBASH_SESSION), "the poll closed a session whose stability never held").toBe(true)
  } finally {
    await stopToolFamilyBoot(boot)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function checkInteractiveBashAbsentWithNoTmuxBinary(): Promise<void> {
  // given: the availability gate reads Bun.which, whose PATH snapshot comes
  // from the process environ, so tmux absence is injected by probing in a
  // child process booted with tmux unresolvable on PATH
  const probeDir = mkdtempSync(join(tmpdir(), "omo-v2-ibash-absent-"))
  const probePath = join(probeDir, "ibash-absent-probe.ts")
  writeFileSync(
    probePath,
    [
      `import "${REPO_ABS}/packages/omo-opencode/src/opencode-v2/parity/rows"`,
      `import { bootToolFamilyEngine, stopToolFamilyBoot } from "${REPO_ABS}/packages/omo-opencode/src/opencode-v2/parity/rows-h-reg-tools"`,
      `import { resetV2ProcessStateForTesting } from "${REPO_ABS}/packages/omo-opencode/src/opencode-v2/runtime/v2-runtime-deps"`,
      "",
      "resetV2ProcessStateForTesting()",
      "const boot = await bootToolFamilyEngine()",
      "try {",
      "  const ids = new Set((await boot.ctx.tool.list()).map((tool) => tool.id))",
      '  console.log("PROBE " + JSON.stringify({ interactiveBash: ids.has("interactive_bash"), grep: ids.has("grep"), task: ids.has("task") }))',
      "} finally {",
      "  await stopToolFamilyBoot(boot)",
      "  process.exit(0)",
      "}",
      "",
    ].join("\n"),
  )
  try {
    // when
    const proc = spawn([process.execPath, "run", probePath], {
      env: { ...process.env, PATH: "/nonexistent-omo-v2-ibash" },
      stdout: "pipe",
      stderr: "pipe",
      signal: AbortSignal.timeout(60_000),
    })
    const stdout = await new Response(proc.stdout).text()
    await proc.exited

    // then
    const probeLine = stdout.split("\n").find((line) => line.startsWith("PROBE "))
    expect(probeLine, "the tmux-absent probe never answered").toBeDefined()
    const probe = JSON.parse((probeLine ?? "PROBE {}").slice("PROBE ".length)) as {
      interactiveBash: boolean
      grep: boolean
      task: boolean
    }
    expect(probe.interactiveBash, "interactive_bash registered without tmux on PATH").toBe(false)
    expect(probe.grep, "the plugin lost its default tools without tmux").toBe(true)
    expect(probe.task, "the plugin lost the task tool without tmux").toBe(true)
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
}

export {
  checkInteractiveBashToolLifecycle,
  checkPollingReadsSessionThroughShim,
  checkInteractiveBashAbsentWithNoTmuxBinary,
}
