import { validatePluginConfig } from "../../config/validate"
import { deriveAgents, deriveConfig, deriveJobBoard, deriveLoop } from "../../features/tui-sidebar/derivers"
import { readMirror } from "../../features/tui-sidebar/mirror-io"
import type { OmoStateSections } from "./contract"

// The omo.state roster sections on the engine side (plan task 36). The V1
// sidebar readView derives agents, jobs and loop from the mirror file the
// engine-side TuiStateMirror writes (buildTuiRuntimeSnapshot -> writeMirror)
// and config from validatePluginConfig; the same two accessors serve the RPC
// state on the server machine, so a TUI attached to a remote server receives
// through omo.state exactly what it used to read from the local file. Every
// accessor degrades to its idle state instead of throwing, the readView
// behavior on a missing or stale mirror.

export async function readOmoStateSections(input: { readonly directory: string }): Promise<OmoStateSections> {
  const mirror = readMirror(input.directory)
  const validation = await validatePluginConfig(input.directory)
  return {
    agents: deriveAgents(mirror),
    jobs: deriveJobBoard(mirror),
    loop: deriveLoop(mirror),
    config: deriveConfig(validation),
  }
}
