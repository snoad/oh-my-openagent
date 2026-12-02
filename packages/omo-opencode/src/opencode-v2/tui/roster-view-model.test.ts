import { describe, expect, it } from "bun:test"

import type { OmoStateSections } from "../rpc/contract"
import { rosterErrorView, sidebarViewFromState } from "./roster-view-model"

const idleSections: OmoStateSections = {
  agents: { kind: "none" },
  config: { kind: "valid" },
  jobs: { kind: "none" },
  loop: { kind: "none" },
  roster: {
    kind: "rows",
    rows: [
      { label: "zed", model: "m2" },
      { label: "alpha", model: "m1" },
    ],
  },
  sidebar: { enabled: true },
}

const theme = { error: "red", text: "white", textMuted: "gray" }

describe("sidebar view model", () => {
  it("#given idle sections with roster rows in the server order #when the view is computed #then the idle view keeps the server order verbatim", () => {
    // given / when
    const view = sidebarViewFromState(idleSections)

    // then: zed before alpha, the server's resolveRoster order, never re-sorted
    expect(view.kind).toBe("idle")
    if (view.kind !== "idle") throw new Error("unexpected view kind")
    expect(view.roster.kind).toBe("rows")
    if (view.roster.kind !== "rows") throw new Error("unexpected roster kind")
    expect(view.roster.rows.map((row) => row.label)).toEqual(["zed", "alpha"])
  })

  it("#given sections with a live agent #when the view is computed #then the view is active regardless of the roster", () => {
    // given
    const sections: OmoStateSections = {
      ...idleSections,
      agents: { kind: "list", agents: [{ name: "sisyphus", status: "busy" }] },
    }

    // when
    const view = sidebarViewFromState(sections)

    // then
    expect(view.kind).toBe("active")
  })

  it("#given an invalid config and nothing live #when the view is computed #then the view is broken with the config messages", () => {
    // given
    const sections: OmoStateSections = {
      ...idleSections,
      roster: { kind: "empty" },
      config: { kind: "invalid", messages: ["boom"] },
    }

    // when
    const view = sidebarViewFromState(sections)

    // then
    expect(view.kind).toBe("broken")
    if (view.kind !== "broken") throw new Error("unexpected view kind")
    expect(view.messages).toEqual(["boom"])
  })

  it("#given a payload without the roster section #when the view is computed #then the roster degrades to empty", () => {
    // given: an older server payload (the keys are optional on the wire type)
    const sections: OmoStateSections = {
      agents: { kind: "none" },
      config: { kind: "valid" },
      jobs: { kind: "none" },
      loop: { kind: "none" },
    }

    // when
    const view = sidebarViewFromState(sections)

    // then
    expect(view.kind).toBe("idle")
    if (view.kind !== "idle") throw new Error("unexpected view kind")
    expect(view.roster).toEqual({ kind: "empty" })
  })

  it("#given a failure message #when the error row is built #then it is one text node carrying the message in the theme error color", () => {
    // given / when
    const nodes = rosterErrorView("omo state unavailable", theme)

    // then
    expect(nodes).toHaveLength(1)
    expect(nodes[0]?.kind).toBe("text")
    expect(nodes[0]?.text).toBe("omo state unavailable")
    expect(nodes[0]?.props["fg"]).toBe("red")
  })
})
