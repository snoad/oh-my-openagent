import { validatePluginConfig } from "../../config/validate"
import {
  deriveAgents,
  deriveConfig,
  deriveJobBoard,
  deriveLoop,
  deriveRoster,
} from "../../features/tui-sidebar/derivers"
import { readMirror } from "../../features/tui-sidebar/mirror-io"
import { resolveRoster } from "../../features/tui-sidebar/roster-resolver"
import type { OmoSidebarGate, OmoStateSections } from "./contract"

// The omo.state roster sections on the engine side (plan tasks 36 and 38).
// The V1 sidebar readView derives agents, jobs and loop from the mirror file
// the engine-side TuiStateMirror writes (buildTuiRuntimeSnapshot ->
// writeMirror) and config from validatePluginConfig; the same two accessors
// serve the RPC state on the server machine, so a TUI attached to a remote
// server receives through omo.state exactly what it used to read from the
// local file. Task 38 adds the two remaining readView sections: the idle
// roster (the exact V1 call deriveRoster(resolveRoster(directory)),
// resolveRoster already degrades to [] on error) and the sidebar gate
// (disabled only when tui.sidebar.enabled is explicitly false, src/tui.ts
// 126-128). Every accessor degrades to its idle state instead of throwing,
// the readView behavior on a missing or stale mirror.

export function sidebarGateOf(config: {
  readonly tui?: { readonly sidebar?: { readonly enabled?: boolean } }
}): OmoSidebarGate {
  return { enabled: config.tui?.sidebar?.enabled !== false }
}

export async function readOmoStateSections(input: { readonly directory: string }): Promise<OmoStateSections> {
  const mirror = readMirror(input.directory)
  const validation = await validatePluginConfig(input.directory)
  return {
    agents: deriveAgents(mirror),
    jobs: deriveJobBoard(mirror),
    loop: deriveLoop(mirror),
    config: deriveConfig(validation),
    roster: deriveRoster(resolveRoster(input.directory)),
    sidebar: sidebarGateOf(validation.config),
  }
}
