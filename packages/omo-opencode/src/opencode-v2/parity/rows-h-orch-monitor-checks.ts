import { expect } from "./bun-test-shim"

import type { ToolContext, ToolDefinition } from "@opencode-ai/plugin"

import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"

import type { OhMyOpenCodeConfig } from "../../config"
import { MonitorConfigSchema } from "../../config/schema/monitor"

import type { FakeV2Context } from "./fake-v2-context"
import { unsafeCast, waitForObservation, settleTurns } from "./rows-h-orch-background-checks"
import {
  expectMonitorProbeTokenization,
  monitorProbeCommand,
  waitForMonitorExitRecorded,
  waitForMonitoredLine,
} from "./rows-h-orch-monitor-probe"
import { bootToolFamilyEngine, stopToolFamilyBoot, type ToolFamilyBoot } from "./rows-h-reg-tools"

// The real-engine check bodies of the wave-4 H-ORCH monitor rows (plan task
// 35); rows-h-orch-monitor.ts holds the row ledger.

const MON_PARENT = "ses_mon_parent"
const MON_LINE = "OQA_MONITORED_LINE_42"
const MON_LABEL = "parity monitor probe"
const MONITOR_ENVELOPE_MARKER = "[OMO MONITOR OUTPUT]"

// batch_max_lines 1 flushes the first output line immediately; the schema
// default flush would wait out flush_interval_ms inside the test budget.
const MONITOR_FAST_FLUSH: NonNullable<OhMyOpenCodeConfig["monitor"]> = MonitorConfigSchema.parse({
  enabled: true,
  batch_max_lines: 1,
  flush_interval_ms: 250,
})

type EngineToolTable = { readonly [name: string]: ToolDefinition | undefined }

function engineMonitorToolOf(boot: ToolFamilyBoot, name: string): ToolDefinition {
  const tools = unsafeCast<EngineToolTable>(boot.runtime.engine.tool ?? {})
  const definition = tools[name]
  expect(definition, `the engine carried no ${name} tool after the monitor.enabled boot`).toBeDefined()
  return definition as ToolDefinition
}

function toolContextOn(ctx: FakeV2Context, sessionID: string): ToolContext {
  return {
    sessionID,
    messageID: `msg_${sessionID}_turn`,
    agent: "sisyphus",
    directory: ctx.location.directory,
    worktree: ctx.location.directory,
    abort: new AbortController().signal,
    metadata: () => {},
    ask: async () => {},
  }
}

type FakeSessionRecord = {
  readonly info: { readonly time: { updated: number; busy?: number; idle?: number } }
  busy: boolean
}

// The snapshot cache keys on the session row stamps, so a fixture mutation
// must move time.updated together with the busy/idle flip.
function markSessionBusy(ctx: FakeV2Context, sessionID: string, busy: boolean): void {
  const record = ctx.__sessions.get(sessionID)
  if (record === undefined) throw new Error(`the fixture session ${sessionID} is missing`)
  const now = Date.now()
  const mutable = unsafeCast<FakeSessionRecord>(record)
  mutable.busy = busy
  if (busy) mutable.info.time.busy = now
  else mutable.info.time.idle = now
  mutable.info.time.updated = now
}

type MonitorAdmission = { readonly sessionID: string; readonly text: string }

function monitorAdmissionsOnto(ctx: FakeV2Context): MonitorAdmission[] {
  return ctx.__calls
    .filter((call) => call.op === "session.prompt")
    .map((call) => unsafeCast<{ sessionID: string; text: string }>(call.args[0]))
    .filter((admission) => admission.sessionID === MON_PARENT && admission.text.includes(MONITOR_ENVELOPE_MARKER))
}

async function executeMonitorTool(boot: ToolFamilyBoot, name: string, args: Record<string, unknown>): Promise<string> {
  const definition = engineMonitorToolOf(boot, name)
  return (await definition.execute(
    unsafeCast<Record<string, never>>(args),
    toolContextOn(boot.ctx, MON_PARENT),
  )) as string
}

async function bootWithMonitorGate(): Promise<ToolFamilyBoot> {
  return bootToolFamilyEngine((config) => ({ ...config, monitor: MONITOR_FAST_FLUSH }))
}

async function checkMonitorToolsAnswerThroughShim(): Promise<void> {
  // given
  const boot = await bootWithMonitorGate()
  try {
    await boot.ctx.session.create({ id: MON_PARENT })

    // given: the spawn argv shape this row relies on, pinned pure
    expectMonitorProbeTokenization()

    // when
    const start = await executeMonitorTool(boot, "monitor_start", { command: monitorProbeCommand(), label: MON_LABEL })
    const monitorID = /monitor_id: (mon_[A-Za-z0-9]+)/.exec(start)?.[1]
    const listed = await waitForObservation(() => {
      const admission = monitorAdmissionsOnto(boot.ctx)[0]
      return admission?.text.includes(MON_LINE) === true ? admission : undefined
    }, "monitor output admission")
    // the probe exits right after its one line; the stop answers against the already exited monitor
    const list = await waitForMonitorExitRecorded(() =>
      executeMonitorTool(boot, "monitor_list", { include_exited: true }),
    )
    const output = await executeMonitorTool(boot, "monitor_output", { monitor_id: monitorID ?? "missing" })
    const stop = await executeMonitorTool(boot, "monitor_stop", { monitor_id: monitorID ?? "missing" })

    // then
    expect(start, "monitor_start did not confirm the start").toContain("Monitor started successfully")
    expect(monitorID, "monitor_start did not name the monitor id").toBeDefined()
    expect(listed.text, "the admitted monitor batch lost the envelope marker").toContain(MONITOR_ENVELOPE_MARKER)
    expect(list, "monitor_list lost the probe label").toContain(MON_LABEL)
    expect(output, "monitor_output lost the monitored line").toContain(MON_LINE)
    expect(stop, "monitor_stop did not confirm the stop").toContain("stopped")
  } finally {
    await stopMonitorBoot(boot)
  }
}

async function checkMonitorInjectorDefersOnBusy(): Promise<void> {
  // given
  const boot = await bootWithMonitorGate()
  try {
    await boot.ctx.session.create({ id: MON_PARENT })
    markSessionBusy(boot.ctx, MON_PARENT, true)

    // when: the batch flushes while the parent reads busy through the shim
    // status map; the gate refuses and the injector defers
    const start = await executeMonitorTool(boot, "monitor_start", { command: monitorProbeCommand(), label: MON_LABEL })
    const monitorID = /monitor_id: (mon_[A-Za-z0-9]+)/.exec(start)?.[1]
    // the bun probe boots slower than the echo child this row replaced:
    // observe the line first or the zero assertion below passes vacuously
    await waitForMonitoredLine(() => executeMonitorTool(boot, "monitor_output", { monitor_id: monitorID ?? "missing" }))
    await settleTurns(120)
    expect(monitorAdmissionsOnto(boot.ctx), "the injector dispatched onto a busy session").toHaveLength(0)

    // the idle edge drives the manager flush; the batch is admitted exactly once
    markSessionBusy(boot.ctx, MON_PARENT, false)
    boot.ctx.__pushEvent({ type: "session.idle", data: { sessionID: MON_PARENT } })
    await waitForObservation(
      () => (monitorAdmissionsOnto(boot.ctx).length >= 1 ? true : undefined),
      "idle-edge admission",
    )
    boot.ctx.__pushEvent({ type: "session.idle", data: { sessionID: MON_PARENT } })
    await settleTurns(60)

    // then
    expect(monitorAdmissionsOnto(boot.ctx), "the idle edges produced more than one admission").toHaveLength(1)
  } finally {
    await stopMonitorBoot(boot)
  }
}

async function checkMonitorGateOffRegistersNothing(): Promise<void> {
  // given: the default config leaves monitor.enabled off
  const boot = await bootToolFamilyEngine()
  try {
    // when
    await boot.ctx.session.create({ id: MON_PARENT })
    boot.ctx.__pushEvent({ type: "session.idle", data: { sessionID: MON_PARENT } })
    await settleTurns(20)

    // then: no monitor tool registered and the idle edge injected nothing
    const tools = await boot.ctx.tool.list()
    for (const name of ["monitor_start", "monitor_stop", "monitor_list", "monitor_output"]) {
      expect(
        tools.some((tool) => tool.id === name),
        `${name} visible without monitor.enabled`,
      ).toBe(false)
    }
    expect(monitorAdmissionsOnto(boot.ctx), "the gated-off boot injected monitor output").toHaveLength(0)
  } finally {
    await stopMonitorBoot(boot)
  }
}

async function stopMonitorBoot(boot: ToolFamilyBoot): Promise<void> {
  try {
    // the deleted-session path stops live monitors and their flush timers
    boot.ctx.__pushEvent({ type: "session.deleted", data: { sessionID: MON_PARENT } })
    await settleTurns(10)
  } finally {
    await stopToolFamilyBoot(boot)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

export { checkMonitorToolsAnswerThroughShim, checkMonitorInjectorDefersOnBusy, checkMonitorGateOffRegistersNothing }
