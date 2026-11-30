import { defineGroup, type IsRow, type ParityRow } from "./rows"
import {
  checkMonitorGateOffRegistersNothing,
  checkMonitorInjectorDefersOnBusy,
  checkMonitorToolsAnswerThroughShim,
} from "./rows-h-orch-monitor-checks"

// Wave-4 H-ORCH monitor rows (plan task 35): the four monitor_* tools and the
// output injector run over the OpenCode 2 client shim. The tools answer
// through the real engine with monitor.enabled on; the injector admits the
// batch through the prompt-async gate and defers while the parent reads busy
// through the shim status map; the translated session.idle edge drives the
// manager flush; the gated-off boot registers nothing and injects nothing.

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

export const hOrchMonitorRows: ParityRow[] = defineGroup("H-ORCH", [
  row(
    "MON-TOOLS",
    "the monitor_* tools answer through the shim with monitor.enabled on: start spawns the command, the output injector admits the batch through the gate onto the parent, list and output report it and stop closes it",
    checkMonitorToolsAnswerThroughShim,
  ),
  row(
    "MON-DEFER",
    "the injector defers while the parent session reads busy through the shim status map and admits exactly once once the translated session.idle edge drives the manager flush",
    checkMonitorInjectorDefersOnBusy,
  ),
  row(
    "MON-GATED-OFF",
    "with monitor.enabled false no monitor tool registers and the session.idle edge injects nothing while the engine boots",
    checkMonitorGateOffRegistersNothing,
  ),
])
