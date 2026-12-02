import type { TuiSetupContext } from "./tui-context-types"
import type { RosterSolidRuntime, RosterTheme } from "./roster-types"

// Structural narrowing of the untyped host members the roster renders with.
// The pinned host context hands out a nested ResolvedTheme and the dynamic
// @opentui/solid import hands out its runtime; neither is imported as a type
// (the boundary rule), so both are narrowed with the "in" + typeof pattern of
// toast-push.ts isOmoRpcClient. themeOf maps the ResolvedTheme categories
// onto the flat V1 token names the reused tui-sidebar view model reads,
// following the host's own V1 migration (packages/theme/src/tui/v1-migrate.ts
// at v2.4.1): text <- text.base, textMuted <- text.muted,
// error/warning/success/info <- text.feedback.<kind>.base,
// borderSubtle <- border.base, accent <- hue.accent[step] with the
// text.action.primary.base fallback.

export function isSolidRuntime(value: unknown): value is RosterSolidRuntime {
  if (typeof value !== "object" || value === null) return false
  if (!("createElement" in value) || !("insert" in value) || !("setProp" in value)) return false
  const { createElement, insert, setProp } = value
  return typeof createElement === "function" && typeof insert === "function" && typeof setProp === "function"
}

// A serialized color is a hex string or an RGBA-like leaf (numeric r, g, b,
// optional numeric a). Anything else, in particular a whole category object
// such as the ResolvedTheme text or border group, maps to undefined: the
// host color parser crashes on it (the 2.4.1 roster crash).
function isColorLeaf(value: unknown): boolean {
  if (typeof value === "string") return true
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  if (!("r" in value) || !("g" in value) || !("b" in value)) return false
  const alphaOk = !("a" in value) || typeof value.a === "number"
  return alphaOk && typeof value.r === "number" && typeof value.g === "number" && typeof value.b === "number"
}

function colorLeaf(value: unknown): unknown {
  return isColorLeaf(value) ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function memberOf<K extends string>(value: unknown, key: K): unknown {
  if (!isRecord(value)) return undefined
  if (!(key in value)) return undefined
  return value[key]
}

// One accent step per themeMode: the host's migration reads accent-family
// text at step 200 for the light AND the dark definition (`primary =
// "$hue.interactive.200"` in both branches), its hueScale anchors the raw
// accent at step 200 in either mode, and its neutral anchors put step 200 at
// the text-contrast end in both, so both themeModes resolve to 200.
const ACCENT_STEP_BY_MODE: Record<"dark" | "light", string> = { dark: "200", light: "200" }

function accentLeaf(resolved: unknown, themeMode: "dark" | "light" | undefined): unknown {
  const step = ACCENT_STEP_BY_MODE[themeMode ?? "dark"]
  const fromHue = colorLeaf(memberOf(memberOf(memberOf(resolved, "hue"), "accent"), step))
  if (fromHue !== undefined) return fromHue
  return colorLeaf(memberOf(memberOf(memberOf(memberOf(resolved, "text"), "action"), "primary"), "base"))
}

function feedbackLeaf(resolved: unknown, kind: string): unknown {
  return colorLeaf(memberOf(memberOf(memberOf(memberOf(resolved, "text"), "feedback"), kind), "base"))
}

export function themeOf(context: TuiSetupContext): RosterTheme | undefined {
  const resolved: unknown = context.theme
  if (typeof resolved !== "object" || resolved === null) return undefined
  return {
    text: colorLeaf(memberOf(memberOf(resolved, "text"), "base")),
    textMuted: colorLeaf(memberOf(memberOf(resolved, "text"), "muted")),
    error: feedbackLeaf(resolved, "error"),
    warning: feedbackLeaf(resolved, "warning"),
    success: feedbackLeaf(resolved, "success"),
    info: feedbackLeaf(resolved, "info"),
    accent: accentLeaf(resolved, context.themeMode),
    borderSubtle: colorLeaf(memberOf(memberOf(resolved, "border"), "base")),
  }
}
