import type { TuiSetupContext } from "./tui-context-types"
import type { RosterSolidRuntime, RosterTheme } from "./roster-types"

// Structural narrowing of the untyped host members the roster renders with.
// The pinned host context hands out a theme and the dynamic @opentui/solid
// import hands out its runtime; neither is imported as a type (the frozen
// TuiSetupContext has no theme, and the OpenTUI version conflict bans the
// tui root module), so both are narrowed with the "in" + typeof pattern of
// toast-push.ts isOmoRpcClient.

export function isSolidRuntime(value: unknown): value is RosterSolidRuntime {
  if (typeof value !== "object" || value === null) return false
  if (!("createElement" in value) || !("insert" in value) || !("setProp" in value)) return false
  const { createElement, insert, setProp } = value
  return typeof createElement === "function" && typeof insert === "function" && typeof setProp === "function"
}

function isRosterTheme(value: unknown): value is RosterTheme {
  return typeof value === "object" && value !== null
}

export function themeOf(context: TuiSetupContext): RosterTheme | undefined {
  if (!("theme" in context)) return undefined
  const candidate: unknown = context.theme
  return isRosterTheme(candidate) ? candidate : undefined
}
