import { registerBtwSideTui } from "./btw-side-wiring"
import type { TuiModuleRegistration } from "./module-list"

// Leaf slot of plan task 39 (btw-side): the btw-side V2 TUI module consumed
// by the ordered module list. register wires the keymap layer, the
// prompt.footer slot, the ctx.data observation and the omo-btw rpc channel,
// and returns a cleanup disposed in reverse order.
export const btwSideModule: TuiModuleRegistration = {
  id: "btw-side",
  register: registerBtwSideTui,
}
