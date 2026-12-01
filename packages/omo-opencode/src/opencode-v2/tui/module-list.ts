import type { OmoToastRecord } from "../rpc/contract"
import { btwSideModule } from "./btw-side-module"
import { rosterModule } from "./roster-module"
import type { TuiSetupContext } from "./tui-context-types"

// The ordered V2 TUI module list (plan task 37). Tasks 38 (roster) and 39
// (btw-side) fill their own leaf files, so parallel waves never append to
// this list; absent slots are skipped so a list with holes stays valid.
// Registration runs in order and the returned cleanup disposes every
// registration in reverse order exactly once.

export type TuiModuleDeps = {
  readonly showOmoToast: (toast: OmoToastRecord) => void
}

export type TuiModuleRegistration = {
  readonly id: string
  readonly register: (context: TuiSetupContext, deps: TuiModuleDeps) => void | (() => void)
}

export const tuiModules: readonly (TuiModuleRegistration | undefined)[] = [rosterModule, btwSideModule]

export function registerTuiModules(
  context: TuiSetupContext,
  deps: TuiModuleDeps,
  modules: readonly (TuiModuleRegistration | undefined)[] = tuiModules,
): () => void {
  const cleanups: (() => void)[] = []
  for (const module of modules) {
    if (module === undefined) continue
    const cleanup = module.register(context, deps)
    if (typeof cleanup === "function") cleanups.push(cleanup)
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const cleanup of [...cleanups].reverse()) cleanup()
  }
}
