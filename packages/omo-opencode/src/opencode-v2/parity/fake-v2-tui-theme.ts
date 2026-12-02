// The ResolvedTheme-shaped fake of the pinned host theme (pinned
// tui/context.d.ts:491 `theme: ResolvedTheme`, :492 `themeMode: "dark" |
// "light"`), nested by category exactly as the live 2.4.1 host serves it:
// RGBA-like color leaves under text/background/border and full 100-900 hue
// scales under hue. Structural data only: no type import from @opencode or
// @opentui.

function rgba(r: number, g: number, b: number): Record<string, number> {
  return { r, g, b }
}

function hueScale(anchor: string): Record<string, string> {
  const steps = ["100", "200", "300", "400", "500", "600", "700", "800", "900"]
  const ramp = ["#241436", anchor, "#40265e", "#4e3270", "#5d3e82", "#6c4a94", "#7b56a6", "#8a62b8", "#996eca"]
  return Object.fromEntries(steps.map((step, index) => [step, ramp[index] ?? anchor]))
}

export const fakeResolvedHostTheme: Record<string, unknown> = {
  hue: {
    accent: hueScale("#b48cff"),
    interactive: hueScale("#6f9bff"),
    neutral: hueScale("#9a9aa8"),
  },
  categorical: [],
  text: {
    base: rgba(0.92, 0.92, 0.95),
    muted: rgba(0.62, 0.62, 0.68),
    faint: rgba(0.4, 0.4, 0.46),
    action: {
      primary: { base: rgba(0.55, 0.68, 1) },
      secondary: { base: rgba(0.62, 0.62, 0.68) },
      destructive: { base: rgba(0.96, 0.42, 0.44) },
    },
    formfield: { base: rgba(0.92, 0.92, 0.95) },
    feedback: {
      error: { base: rgba(0.96, 0.42, 0.44) },
      warning: { base: rgba(0.96, 0.78, 0.36) },
      success: { base: rgba(0.44, 0.86, 0.56) },
      info: { base: rgba(0.46, 0.72, 0.96) },
    },
  },
  background: {
    base: rgba(0.07, 0.07, 0.1),
    raised: { base: rgba(0.12, 0.12, 0.16), high: rgba(0.16, 0.16, 0.2), max: rgba(0.2, 0.2, 0.24) },
    action: { primary: { base: rgba(0.2, 0.2, 0.3) } },
    formfield: { base: rgba(0.1, 0.1, 0.13) },
    feedback: {
      error: { base: rgba(0.07, 0.07, 0.1) },
      warning: { base: rgba(0.07, 0.07, 0.1) },
      success: { base: rgba(0.07, 0.07, 0.1) },
      info: { base: rgba(0.07, 0.07, 0.1) },
    },
  },
  border: { base: rgba(0.28, 0.28, 0.34) },
}
