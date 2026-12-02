import { describe, expect, it } from "bun:test"

import type { ViewNode } from "../../features/tui-sidebar/element-helpers"
import { buildViewNodes } from "../../features/tui-sidebar/render-view"
import type { OmoStateSections } from "../rpc/contract"
import { sidebarViewFromState } from "./roster-view-model"
import { themeOf } from "./roster-runtime"
import type { TuiSetupContext } from "./tui-context-types"

// The roster theme mapping (plan task 38 review follow-up): the pinned host
// hands the adapter a ResolvedTheme nested by category, while the reused V1
// view model reads the flat V1 token names. These tests pin the host's own
// V1 migration (v1-migrate.ts at v2.4.1) leaf per token, the accent step
// selection per themeMode, and the crash regression that kept the real
// 2.4.1 sidebar from rendering the roster.

function rgba(r: number, g: number, b: number): Record<string, number> {
  return { r, g, b }
}

const textBaseLeaf = rgba(0.91, 0.91, 0.94)
const textMutedLeaf = rgba(0.61, 0.61, 0.66)
const actionPrimaryLeaf = rgba(0.55, 0.68, 1)
const borderBaseLeaf = rgba(0.29, 0.29, 0.35)
const errorLeaf = "#ff5555"
const warningLeaf = "#ffcc44"
const successLeaf = "#44cc66"
const infoLeaf = "#55aaff"
const accentStepLeaf = "#7c3aed"

function accentScale(): Record<string, string> {
  return {
    "100": "#4c1d95",
    "200": accentStepLeaf,
    "300": "#8b5cf6",
    "400": "#a78bfa",
    "500": "#c4b5fd",
    "600": "#d8b4fe",
    "700": "#e9d5ff",
    "800": "#f3e8ff",
    "900": "#faf5ff",
  }
}

function resolvedHostTheme(withHueAccent: boolean): Record<string, unknown> {
  const hue: Record<string, unknown> = {
    accent: accentScale(),
    interactive: accentScale(),
    neutral: accentScale(),
  }
  if (!withHueAccent) delete hue.accent
  return {
    hue,
    categorical: [],
    text: {
      base: textBaseLeaf,
      muted: textMutedLeaf,
      action: { primary: { base: actionPrimaryLeaf } },
      formfield: { base: textBaseLeaf },
      feedback: {
        error: { base: errorLeaf },
        warning: { base: warningLeaf },
        success: { base: successLeaf },
        info: { base: infoLeaf },
      },
    },
    background: { base: rgba(0.07, 0.07, 0.09) },
    border: { base: borderBaseLeaf },
  }
}

function hostContext(theme: unknown, themeMode: "dark" | "light" = "dark"): TuiSetupContext {
  return { theme, themeMode }
}

const idleSections: OmoStateSections = {
  agents: { kind: "none" },
  config: { kind: "valid" },
  jobs: { kind: "none" },
  loop: { kind: "none" },
  roster: { kind: "rows", rows: [{ label: "sisyphus", model: "glm" }] },
  sidebar: { enabled: true },
}

const activeSections: OmoStateSections = {
  agents: { kind: "list", agents: [{ name: "sisyphus", status: "busy" }] },
  config: { kind: "invalid", messages: ["bad key"] },
  jobs: { kind: "list", jobs: [{ title: "research", status: "running" }] },
  loop: {
    kind: "live",
    goalsDone: 1,
    goalsTotal: 3,
    pass: 2,
    fail: 1,
    pending: 2,
    blocked: 0,
    activeGoal: null,
  },
  roster: { kind: "rows", rows: [{ label: "sisyphus", model: "glm" }] },
  sidebar: { enabled: true },
}

const brokenSections: OmoStateSections = {
  agents: { kind: "none" },
  config: { kind: "invalid", messages: ["bad key", "worse key"] },
  jobs: { kind: "none" },
  loop: { kind: "none" },
  roster: { kind: "empty" },
  sidebar: { enabled: true },
}

function collectColorProps(nodes: readonly ViewNode[]): unknown[] {
  const values: unknown[] = []
  const walk = (node: ViewNode): void => {
    for (const name of ["fg", "borderColor"]) {
      if (name in node.props) values.push(node.props[name])
    }
    for (const child of node.children ?? []) walk(child)
  }
  for (const node of nodes) walk(node)
  return values
}

// Hand-written host color contract (independent of the production guard):
// a serialized color is a string, an RGBA-like leaf, or absent. A category
// object here is what String()-ifies to "[object Object]" and crashes the
// host color parser.
function isHostColorOrUndefined(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value === "string") return true
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  return (
    "r" in value &&
    "g" in value &&
    "b" in value &&
    typeof value.r === "number" &&
    typeof value.g === "number" &&
    typeof value.b === "number"
  )
}

describe("roster theme mapping", () => {
  it("#given a ResolvedTheme-shaped theme in dark mode #when themeOf maps it #then every V1 token is the exact ResolvedTheme leaf the host migration defines", () => {
    // given
    const context = hostContext(resolvedHostTheme(true))

    // when
    const mapped = themeOf(context)

    // then: the host migration leaves (v1-migrate.ts at v2.4.1)
    expect(mapped?.text).toBe(textBaseLeaf)
    expect(mapped?.textMuted).toBe(textMutedLeaf)
    expect(mapped?.error).toBe(errorLeaf)
    expect(mapped?.warning).toBe(warningLeaf)
    expect(mapped?.success).toBe(successLeaf)
    expect(mapped?.info).toBe(infoLeaf)
    expect(mapped?.borderSubtle).toBe(borderBaseLeaf)
    expect(mapped?.accent).toBe(accentStepLeaf)
  })

  it("#given a ResolvedTheme-shaped theme in light mode #when themeOf maps the accent #then the light-mode accent step leaf is selected", () => {
    // given
    const context = hostContext(resolvedHostTheme(true), "light")

    // when
    const mapped = themeOf(context)

    // then
    expect(mapped?.accent).toBe(accentStepLeaf)
  })

  it("#given a ResolvedTheme without hue.accent #when themeOf maps it #then the accent falls back to text.action.primary.base", () => {
    // given
    const context = hostContext(resolvedHostTheme(false))

    // when
    const mapped = themeOf(context)

    // then
    expect(mapped?.accent).toBe(actionPrimaryLeaf)
  })

  it("#given the mapped ResolvedTheme #when every view kind renders through buildViewNodes #then no fg or borderColor prop is a category object", () => {
    // given
    const mapped = themeOf(hostContext(resolvedHostTheme(true))) ?? {}
    const kinds: OmoStateSections[] = [activeSections, brokenSections, idleSections]

    for (const sections of kinds) {
      // when
      const props = collectColorProps(buildViewNodes(sidebarViewFromState(sections), mapped))

      // then: the host crash regression (undefined is not an object)
      expect(props.length).toBeGreaterThan(0)
      for (const value of props) {
        expect(isHostColorOrUndefined(value)).toBe(true)
      }
    }
  })

  it("#given a theme of an unknown shape #when themeOf maps it #then every token is undefined and non-object themes yield undefined", () => {
    // given
    const unknownShape = themeOf(hostContext({ unrelated: true }))
    const v1FlatShape = themeOf(hostContext({ text: "#fff", error: "red" }))

    // when / then: every token degrades to undefined (uncolored render)
    for (const mapped of [unknownShape, v1FlatShape]) {
      expect(mapped?.text).toBeUndefined()
      expect(mapped?.textMuted).toBeUndefined()
      expect(mapped?.error).toBeUndefined()
      expect(mapped?.warning).toBeUndefined()
      expect(mapped?.success).toBeUndefined()
      expect(mapped?.info).toBeUndefined()
      expect(mapped?.accent).toBeUndefined()
      expect(mapped?.borderSubtle).toBeUndefined()
    }

    // and a missing or non-object theme yields no theme at all
    expect(themeOf(hostContext(undefined))).toBeUndefined()
    expect(themeOf(hostContext("nope"))).toBeUndefined()
    expect(themeOf({})).toBeUndefined()
  })
})
