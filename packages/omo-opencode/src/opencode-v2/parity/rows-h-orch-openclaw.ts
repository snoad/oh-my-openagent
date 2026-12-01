import { defineGroup, type IsRow, type ParityRow } from "./rows"
import {
  checkOpenclawDispatchesTranslatedEvents,
  checkOpenclawOffDispatchesNothing,
} from "./rows-h-orch-openclaw-checks"

// Wave-4 H-ORCH openclaw rows (plan task 35): the outbound dispatch runs over
// the OpenCode 2 event translation. The three translated session events POST
// their mapped wakes (session-start, stop, session-end) to a local test
// endpoint with the session id; with no openclaw config the same events
// dispatch nothing.

function row(
  suffix: string,
  title: string,
  check: () => void | Promise<void>,
): {
  readonly suffix: string
  readonly title: string
  readonly kind: "hermetic"
  readonly is: IsRow[]
  readonly wave: 4
  readonly status: "checked"
  readonly check: () => void | Promise<void>
} {
  return { suffix, title, kind: "hermetic", is: ["IS-8"], wave: 4, status: "checked", check }
}

export const hOrchOpenclawRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "OPENCLAW-DISPATCH",
    "the translated session.created, session.idle and session.deleted events dispatch exactly one openclaw wake each (session-start, stop, session-end) to a local gateway with the session id",
    checkOpenclawDispatchesTranslatedEvents,
  ),
  row(
    "OPENCLAW-GATED-OFF",
    "without an openclaw config the same translated events dispatch no wake",
    checkOpenclawOffDispatchesNothing,
  ),
])
