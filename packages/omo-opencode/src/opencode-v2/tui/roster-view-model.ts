import { computeView } from "../../features/tui-sidebar/compute-view"
import { text } from "../../features/tui-sidebar/element-helpers"
import type { ViewNode } from "../../features/tui-sidebar/element-helpers"
import type { SidebarView } from "../../features/tui-sidebar/state-types"
import type { OmoStateSections } from "../rpc/contract"
import type { RosterTheme } from "./roster-types"

// The pure half of the V2 sidebar roster (plan task 38): the omo.state()
// sections become the V1 SidebarView through the existing computeView, and a
// rejected state read becomes one error row. The idle roster rows are passed
// through in the server's order (resolveRoster sorts on the engine side);
// nothing here re-sorts or reshapes them.

export function sidebarViewFromState(state: OmoStateSections): SidebarView {
  return computeView({
    config: state.config,
    roster: state.roster ?? { kind: "empty" },
    agents: state.agents,
    jobs: state.jobs,
    loop: state.loop,
  })
}

export function rosterErrorView(message: string, theme: RosterTheme): ViewNode[] {
  return [text({ fg: theme.error }, message)]
}
