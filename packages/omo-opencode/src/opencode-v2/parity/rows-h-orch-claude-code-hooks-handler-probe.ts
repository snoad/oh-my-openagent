import { existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { executeHookCommand as executeHookCommandDirect } from "@oh-my-opencode/utils/command-executor/execute-hook-command"

import { executeHookCommand, findMatchingHooks, transformToolName } from "../../shared"
import { appendTranscriptEntry } from "../../hooks/claude-code-hooks/transcript"
import { clearClaudeHooksConfigCache, loadClaudeHooksConfig } from "../../hooks/claude-code-hooks/config"
import {
  isHookCommandDisabled,
  loadPluginExtendedConfig,
  type PluginExtendedConfig,
} from "../../hooks/claude-code-hooks/config-loader"
import { dispatchHook } from "../../hooks/claude-code-hooks/dispatch-hook"
import { executePreToolUseHooks } from "../../hooks/claude-code-hooks/pre-tool-use"
import type { ClaudeHooksConfig } from "../../hooks/claude-code-hooks/types"
import { hookMarkerCommand, markerPath, type MarkerName } from "./rows-h-orch-claude-code-hooks-diagnostics"
import type { ToolFamilyBoot } from "./rows-h-reg-tools"

// Handler-chain probe for the CC-HOOKS-MAPPED marker timeout (plan task 35):
// the failure message replays the composed tool.execute.before chain at the
// failure site (handler inputs, config as the handler sees it, function
// identity, direct PreToolUse step, composed handler, ctx refire) so the CI
// log names the exact broken link. Test-only; composed by the checks file.

export interface ClaudeCodeHookProbeDeps {
  readonly boot: ToolFamilyBoot
  readonly session: string
  readonly beforeEvent: () => Record<string, unknown>
}

const PARITY_FILE = "/tmp/fake-v2/parity-file.txt"

function short(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}...` : value
}

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name} ${error.message}` : String(error)
}

async function guarded(label: string, run: () => Promise<string>): Promise<string> {
  try {
    return `${label}: ${await run()}`
  } catch (error) {
    return `${label}: threw ${short(errorText(error), 200)}`
  }
}

function settingsHooksSummary(path: string): string {
  if (!existsSync(path)) return "missing"
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { hooks?: Record<string, unknown> }
    const hooks = parsed.hooks
    if (hooks === undefined) return "exists hooks=none"
    const keys = Object.keys(hooks)
      .sort()
      .map((key) => {
        const matchers = hooks[key]
        return `${key}=${Array.isArray(matchers) ? String(matchers.length) : "?"}`
      })
      .join(",")
    return `exists hooks=${keys.length > 0 ? keys : "none"}`
  } catch (error) {
    return `exists parse-error=${short(errorText(error), 120)}`
  }
}

async function pollMarker(dir: string, name: MarkerName, boundMs: number): Promise<boolean> {
  const deadline = Date.now() + boundMs
  for (;;) {
    if (existsSync(markerPath(dir, name))) return true
    if (Date.now() >= deadline) return false
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
  }
}

export async function claudeCodeHookHandlerProbe(
  dir: string,
  name: MarkerName,
  deps: ClaudeCodeHookProbeDeps,
): Promise<string[]> {
  const lines: string[] = []
  const ctxDirectory = deps.boot.runtime.directory
  const claudeDir = process.env["CLAUDE_CONFIG_DIR"]

  // A: handler inputs
  lines.push(
    `cwd=${process.cwd()} claudeConfigDir=${String(claudeDir)} claudeSettingsJson=${settingsHooksSummary(claudeDir === undefined ? "" : join(claudeDir, "settings.json"))} projectSettingsJson=${settingsHooksSummary(join(process.cwd(), ".claude", "settings.json"))} ctxDirectory=${ctxDirectory} ctxDirExists=${String(existsSync(ctxDirectory))} tmpdir=${tmpdir()}`,
  )

  // B: the config exactly as the handler reloads it
  let config: ClaudeHooksConfig | null = null
  let extended: PluginExtendedConfig | null = null
  lines.push(
    await guarded("config", async () => {
      clearClaudeHooksConfigCache()
      config = await loadClaudeHooksConfig()
      extended = await loadPluginExtendedConfig()
      const keys =
        config === null
          ? "null"
          : Object.entries(config)
              .map(([event, matchers]) => `${event}=${String(matchers?.length ?? 0)}`)
              .join(",")
      const readMatchers =
        config === null ? "n/a" : String(findMatchingHooks(config, "PreToolUse", transformToolName("read")).length)
      const disabled = JSON.stringify(extended.disabledHooks ?? null) ?? "null"
      return `keys=${keys} readPreMatcherCount=${readMatchers} disabledHooks=${short(disabled, 160)}`
    }),
  )

  // C: function identity (a mock.module leftover shows up in the source text)
  lines.push(`executeHookCommand sharedVsUtilsIdentical=${String(executeHookCommand === executeHookCommandDirect)}`)
  const identities: Array<[string, unknown]> = [
    ["executePreToolUseHooks", executePreToolUseHooks],
    ["dispatchHook", dispatchHook],
    ["appendTranscriptEntry", appendTranscriptEntry],
    ["loadClaudeHooksConfig", loadClaudeHooksConfig],
    ["isHookCommandDisabled", isHookCommandDisabled],
  ]
  for (const [label, fn] of identities) lines.push(`${label} src=${short(String(fn), 100)}`)

  // D: direct replay of the PreToolUse step
  lines.push(
    await guarded("preToolUseReplay", async () => {
      let outcome: string
      try {
        const result = await executePreToolUseHooks(
          {
            sessionId: deps.session,
            toolName: "read",
            toolInput: { filePath: PARITY_FILE },
            cwd: ctxDirectory,
            toolUseId: "call_diag_pre",
          },
          config,
          extended,
        )
        const reason = short(JSON.stringify(result.reason ?? ""), 120)
        outcome =
          `decision=${result.decision} reason=${reason} hookName=${String(result.hookName)} ` +
          `elapsedMs=${String(result.elapsedMs)}`
      } catch (error) {
        outcome = `threw ${short(errorText(error), 160)}`
      }
      return `${outcome} markerAfter=${String(existsSync(markerPath(dir, name)))}`
    }),
  )

  // E: replay of the real composed handler
  lines.push(
    await guarded("engineReplay", async () => {
      const handler = deps.boot.runtime.engine["tool.execute.before"]
      if (handler === undefined) return "handler missing markerAfter=false"
      let outcome = "resolved"
      try {
        await handler(
          { tool: "read", sessionID: deps.session, callID: "call_diag_engine" },
          { args: { filePath: PARITY_FILE } },
        )
      } catch (error) {
        outcome = `threw ${short(errorText(error), 160)}`
      }
      return `${outcome} markerAfter=${String(await pollMarker(dir, name, 2000))}`
    }),
  )

  // F: re-fire through the fake ctx exactly as the row does
  lines.push(
    await guarded("ctxRefire", async () => {
      let outcome = "ok"
      try {
        await deps.boot.ctx.__fire("tool", "execute.before", deps.beforeEvent())
      } catch (error) {
        outcome = `threw ${short(errorText(error), 160)}`
      }
      return `${outcome} markerAfter=${String(await pollMarker(dir, name, 2000))}`
    }),
  )

  // G: the direct runner call with the row's real cwd
  lines.push(
    await guarded("runnerRowCwd", async () => {
      const started = Date.now()
      const result = await executeHookCommandDirect(hookMarkerCommand(dir, name), "", ctxDirectory, {
        forceZsh: true,
        zshPath: "/bin/zsh",
      })
      return (
        `elapsed=${String(Date.now() - started)}ms exitCode=${String(result.exitCode)} ` +
        `stderr=${short(JSON.stringify(result.stderr ?? ""), 120)}`
      )
    }),
  )

  return lines
}
