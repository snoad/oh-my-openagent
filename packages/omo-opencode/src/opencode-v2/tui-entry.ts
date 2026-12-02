import * as Plugin from "@opencode/plugin/tui/plugin"

// The OpenCode 2 TUI entry seam. Only the zero-dependency define leaf is
// evaluated at load, so a V1 TUI host that loads dist/tui.js pays for that
// alone; the V2 TUI modules sit behind the dynamic import below and evaluate
// only when an OpenCode 2 TUI host calls setup (the lazy-evaluation marker
// lives in tui/module-marker.ts, set by tui/setup.ts).
export const opencodeV2Tui = Plugin.define({
  id: "oh-my-openagent:tui",
  setup: async (context) => {
    const module = await import("./tui/setup")
    return module.setupV2Tui(context)
  },
})
