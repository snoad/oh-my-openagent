import { expect } from "./bun-test-shim"

import { tokenizeCommand } from "../../tools/interactive-bash/tools"

// The monitor probe command shape for the wave-4 H-ORCH monitor rows (plan
// task 35 platform honesty): spawnMonitoredProcess tokenizes the command and
// spawns argv directly with no shell, so argv[0] must be a real executable on
// every platform. echo is only a shell builtin on Windows; the bun runtime is
// a real executable on all three CI legs. tokenizeCommand drops one escape
// backslash, so a win32 exec path must double its backslashes to survive the
// tokenizer into the real single-backslash path.

const MON_LINE = "OQA_MONITORED_LINE_42"

export function monitorProbeCommand(): string {
  const execPath = process.platform === "win32" ? process.execPath.replaceAll("\\", "\\\\") : process.execPath
  return `"${execPath}" -e "console.log('${MON_LINE}')"`
}

// Pure pin of the spawn argv shape the monitor rows rely on: the bun probe
// tokenizes to a directly spawnable argv, and a Windows-style path string
// with doubled backslashes fed through the same tokenizer round-trips into
// the real path, which pins the win32 doubled form here on Linux too.
export function expectMonitorProbeTokenization(): void {
  expect(tokenizeCommand(monitorProbeCommand()), "the probe command must tokenize to a spawnable argv").toEqual([
    process.execPath,
    "-e",
    `console.log('${MON_LINE}')`,
  ])
  const windowsExecPath = ["C:", "tools", "bun", "bun.exe"].join("\\")
  expect(
    tokenizeCommand(`"${windowsExecPath.replaceAll("\\", "\\\\")}" -e "console.log('${MON_LINE}')"`),
    "the Windows-style doubled-backslash path must survive the tokenizer",
  ).toEqual([windowsExecPath, "-e", `console.log('${MON_LINE}')`])
}

// Bounded observable poll on the real list tool: the probe child exits right
// after its one line, and monitor_stop must answer against the already
// exited monitor, the path where the group kill is a no-op on Windows.
export async function waitForMonitorExitRecorded(listTool: () => Promise<string>): Promise<string> {
  const deadline = Date.now() + 4000
  for (;;) {
    const list = await listTool()
    if (list.includes('"status":"exited"')) return list
    if (Date.now() >= deadline) throw new Error("the probe monitor never recorded its exit")
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

// Bounded observable poll on the real output tool: the probe child is the bun
// runtime and boots slower than the echo child this row replaced, so a
// deferral check that only settles turns can judge before the line exists.
// monitor_output reads the retained ring buffer without draining it, so the
// poll is side-effect free for the batcher flush it precedes.
export async function waitForMonitoredLine(outputTool: () => Promise<string>): Promise<string> {
  const deadline = Date.now() + 4000
  for (;;) {
    const output = await outputTool()
    if (output.includes(MON_LINE)) return output
    if (Date.now() >= deadline) throw new Error("the monitor output never carried the monitored line within 4000ms")
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}
