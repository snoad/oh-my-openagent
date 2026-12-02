import { describe, expect, it } from "bun:test"

import { btwSideModule } from "./btw-side-module"
import { registerTuiModules, tuiModules } from "./module-list"
import { rosterModule } from "./roster-module"

describe("V2 TUI module list leaves", () => {
  it("#given the shipped module list #when its slots are inspected #then it holds exactly the roster and btw-side leaves in order", () => {
    // given / when / then
    expect(tuiModules).toEqual([rosterModule, btwSideModule])
    expect(tuiModules).toHaveLength(2)
    expect(rosterModule?.id).toBe("sidebar-roster")
    expect(btwSideModule?.id).toBe("btw-side")
  })

  it("#given the shipped module list and a host context without an rpc client #when modules register #then no toast is shown and the cleanup is a repeatable no-op", () => {
    // given
    const showCalls: unknown[] = []

    // when
    const cleanup = registerTuiModules({}, { showOmoToast: (toast) => showCalls.push(toast) })
    cleanup()
    cleanup()

    // then
    expect(showCalls).toEqual([])
  })
})
