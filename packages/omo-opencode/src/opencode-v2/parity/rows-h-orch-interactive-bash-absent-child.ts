// The tmux-absent child entry the H-ORCH-IBASH-ABSENT parity row boots by
// path (`bun run <this file>`): tmux is unresolvable on PATH, so the probe
// prints the tool set the engine registers without it. Committed source, not
// generated: on Windows an absolute import specifier and the relative
// resolution of the same module are two module keys, and the second rows.ts
// evaluation died in a TDZ while hBoundRows was still initializing. The cycle
// must be entered at rows.ts exactly like a test file, hence the bare ./rows
// import before the named imports.
import "./rows"

import { bootToolFamilyEngine, stopToolFamilyBoot } from "./rows-h-reg-tools"
import { resetV2ProcessStateForTesting } from "../runtime/v2-runtime-deps"

resetV2ProcessStateForTesting()
const boot = await bootToolFamilyEngine()
try {
  const ids = new Set((await boot.ctx.tool.list()).map((tool) => tool.id))
  console.log(
    "PROBE " +
      JSON.stringify({ interactiveBash: ids.has("interactive_bash"), grep: ids.has("grep"), task: ids.has("task") }),
  )
} finally {
  await stopToolFamilyBoot(boot)
  process.exit(0)
}
