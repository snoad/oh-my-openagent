// The one setup log line of the V2 TUI entry (plan task 37), in the
// established `[opencode-v2]` console.warn convention. The outcome travels
// as data (supported flag, missing member, push availability, module count)
// so the line is machine-consumable and never asserts wording.

export type TuiSetupOutcome =
  | { readonly supported: true; readonly push: boolean; readonly modules: number }
  | { readonly supported: false; readonly missing: string }

const TUI_SETUP_LOG_PREFIX = "[opencode-v2:tui] setup"

export function logTuiSetup(
  outcome: TuiSetupOutcome,
  notify: (line: string) => void = (line) => console.warn(line),
): void {
  notify(`${TUI_SETUP_LOG_PREFIX} ${JSON.stringify(outcome)}`)
}
