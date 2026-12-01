import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

import { executeHookCommand } from "@oh-my-opencode/utils/command-executor/execute-hook-command"
import { findBashPath, findZshPath } from "@oh-my-opencode/utils/command-executor/shell-path"

// Marker naming plus the timeout diagnostics of the wave-4 H-ORCH Claude
// Code hooks rows: when a marker never lands the failure message must carry
// the decisive environment facts (which login shell the runner would pick,
// whether a direct shell can append to the marker at all and what the real
// hook runner does with the row command), computed at the failure site so
// the CI log explains itself. The historical fresh-machine cause was the
// hook runner's working directory not existing; createFakeV2Context now
// creates the fake ctx location directory at boot, and these diagnostics
// stay for any future missing-marker failure.

export type MarkerName = "pre" | "post" | "stop" | "compact"

export function markerPath(dir: string, name: MarkerName): string {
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

export function hookMarkerCommand(dir: string, name: MarkerName): string {
  return `echo ${name} >> "${markerCommandPath(dir, name)}"`
}

function directProbeStatus(status: number | null, signal: NodeJS.Signals | null, error: Error | undefined): string {
  if (error !== undefined) return `error=${error.message}`
  if (status === null) return `status=null signal=${String(signal)}`
  return `status=${String(status)}`
}

export async function claudeCodeHookMarkerTimeoutDiagnostics(dir: string, name: MarkerName): Promise<string> {
  const path = markerPath(dir, name)
  const commandPath = markerCommandPath(dir, name)
  const zsh = findZshPath("/bin/zsh")
  const bash = findBashPath()
  const shell = zsh ?? bash
  const lines: string[] = [
    `platform=${process.platform}`,
    `tmpdir=${tmpdir()}`,
    `HOME=${String(process.env["HOME"])}`,
    `zshPath=${String(zsh)}`,
    `bashPath=${String(bash)}`,
    `marker exists=${String(existsSync(path))} path=${path}`,
  ]

  if (shell !== null) {
    const directStarted = Date.now()
    const direct = spawnSync(shell, ["-lc", `echo direct >> "${commandPath}"`], {
      cwd: dir,
      encoding: "utf8",
      timeout: 10_000,
    })
    const directElapsedMs = Date.now() - directStarted
    lines.push(
      `direct ${shell} -lc: elapsed=${String(directElapsedMs)}ms ` +
        directProbeStatus(direct.status, direct.signal, direct.error),
    )
  } else {
    lines.push("direct probe skipped: no zsh or bash on the runner candidate paths")
  }

  const runnerStarted = Date.now()
  const runner = await executeHookCommand(hookMarkerCommand(dir, name), "", dir, {
    forceZsh: true,
    zshPath: "/bin/zsh",
  })
  const runnerElapsedMs = Date.now() - runnerStarted
  lines.push(
    `executeHookCommand: elapsed=${String(runnerElapsedMs)}ms exitCode=${String(runner.exitCode)} ` +
      `stdout=${JSON.stringify(runner.stdout ?? "")} stderr=${JSON.stringify(runner.stderr ?? "")}`,
  )
  return lines.join("; ")
}
