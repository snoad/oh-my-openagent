// The one registration-outcome log line of the btw-side V2 TUI module (plan
// task 39), in the established `[opencode-v2:tui]` console.warn convention
// (mirrors setup-log.ts). The outcome travels as data (registered flag, the
// claimed slot path and placement, the keymap layer presence, the reason when
// the module degraded) so the line is machine-consumable and never asserts
// wording.

export type BtwSideRegistrationOutcome =
  | { readonly registered: true; readonly slot: string; readonly placement: string; readonly layer: boolean }
  | { readonly registered: false; readonly reason: string }

const BTW_SIDE_LOG_PREFIX = "[opencode-v2:tui] btw-side"

export function logBtwSideRegistration(
  outcome: BtwSideRegistrationOutcome,
  notify: (line: string) => void = (line) => console.warn(line),
): void {
  notify(`${BTW_SIDE_LOG_PREFIX} ${JSON.stringify(outcome)}`)
}
