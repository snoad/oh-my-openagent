import { hTuiBtwRows } from "./rows-h-tui-btw"
import { hTuiRosterRows } from "./rows-h-tui-roster"
import { hTuiRpcRows } from "./rows-h-tui-rpc"
import { hTuiSetupRows } from "./rows-h-tui-setup"
import type { ParityRow } from "./rows"

// Group index of the H-TUI rows: one import and one spread in rows.ts for
// the whole group (rows.ts sits at the 200-line edge). rpc channel first,
//, lazy setup second, roster third and
// btw-side fourth own their leaf files.
export const hTuiRows: ParityRow[] = [...hTuiRpcRows, ...hTuiSetupRows, ...hTuiRosterRows, ...hTuiBtwRows]
