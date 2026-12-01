// The module-level side-effect marker of the V2 TUI setup (plan task 37):
// tui/setup.ts flips `evaluated` when the module evaluates, so a test can
// prove a V1 TUI host that loads dist/tui.js never evaluates the V2 TUI
// modules. setupV2Tui also refreshes the flag on every call, which keeps the
// marker test order-robust in the shared bun test process (a module evaluates
// once per process, but the lazy claim is re-checkable per call).

export const tuiSetupModuleMarker = { evaluated: false }
