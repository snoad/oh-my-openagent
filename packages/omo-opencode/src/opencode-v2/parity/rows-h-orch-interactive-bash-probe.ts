import { join, sep } from "node:path"

// The absolute worktree root the subprocess probe imports the row harness
// through: a mkdtemp script cannot resolve the workspace by walking up.
// Forward slashes only: inside generated source a Windows backslash root is
// parsed as string escapes, so every import specifier in the probe breaks
// before the script runs.
export const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..", "..")
  .split(sep)
  .join("/")

// The tmux-absent child probe source. Shared by the IBASH-ABSENT check and
// rows-h-orch-interactive-bash-probe.test.ts so the generated source the row
// boots is exactly the source the test proves backslash-free. The optional
// root lets the test synthesize the Windows runner shape on every platform.
export function ibashAbsentProbeSource(root: string = REPO_ROOT): string {
  return [
    `import "${root}/packages/omo-opencode/src/opencode-v2/parity/rows"`,
    `import { bootToolFamilyEngine, stopToolFamilyBoot } from "${root}/packages/omo-opencode/src/opencode-v2/parity/rows-h-reg-tools"`,
    `import { resetV2ProcessStateForTesting } from "${root}/packages/omo-opencode/src/opencode-v2/runtime/v2-runtime-deps"`,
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
  ].join("\n")
}

// A copied environ with every casing of the path variable removed before one
// canonical PATH key is set: on Windows the environ carries the search path
// under Path, so spreading process.env and adding PATH leaves two keys and
// which one the child resolves is undefined.
export function childEnvWithoutPathEntries(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toLowerCase() === "path") {
      continue
    }
    env[key] = value
  }
  env.PATH = "/nonexistent-omo-v2-ibash"
  return env
}
