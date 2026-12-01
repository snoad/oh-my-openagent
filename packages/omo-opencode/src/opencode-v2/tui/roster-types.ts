import type { TuiPollScheduler } from "./toast-poller"

// Structural slices of the pinned OpenCode 2 TUI host members the roster
// module consumes but the frozen TuiSetupContext does not declare: the
// resolved theme (pinned tui/context.d.ts:491 `theme: ResolvedTheme`) and
// the solid runtime primitives the V1 materializer drove (src/tui.ts
// SolidRuntime over @opentui/solid). Everything stays structural: the
// pinned host values are narrowed with predicates, never imported, so the
// OpenTUI version conflict stays out of the adapter.

export type RosterTheme = {
  readonly error?: unknown
  readonly text?: unknown
  readonly textMuted?: unknown
  readonly warning?: unknown
  readonly success?: unknown
  readonly info?: unknown
  readonly accent?: unknown
  readonly borderSubtle?: unknown
}

export type RosterSolidNode = unknown

export type RosterSolidRuntime = {
  readonly createElement: (tag: string) => RosterSolidNode
  readonly insert: (parent: RosterSolidNode, child: RosterSolidNode | string) => unknown
  readonly setProp: (node: RosterSolidNode, name: string, value: unknown) => unknown
}

// The one registration marker payload ([opencode-v2:tui] roster + JSON).
export type RosterMarker = {
  readonly registered: boolean
  readonly slot: string
  readonly placement: string
  readonly reason?: string
  readonly mode?: string
}

export type RosterModuleOptions = {
  readonly scheduler?: TuiPollScheduler
  readonly notify?: (line: string) => void
  readonly loadSolid?: () => Promise<RosterSolidRuntime | undefined>
}
