import { expect } from "./bun-test-shim"

import { POLL_INTERVAL_MS } from "../../features/tui-sidebar/constants"
import type { OmoStateSections } from "../rpc/contract"
import { registerSidebarRoster } from "../tui/sidebar-roster"
import { rosterErrorView, sidebarViewFromState } from "../tui/roster-view-model"
import { createFakeRosterHost, createFakeSolidRuntime, fakeNodeTexts } from "./fake-v2-tui-roster-host"
import { defineGroup, type ParityRow } from "./rows"

// Wave-5 H-TUI roster rows (plan task 38): the sidebar view model (the
// omo.state sections through the existing computeView, the server-order
// roster rows, the failure row) and the real roster registration driven over
// a structural fake host (the sidebar.content append claim, the interval
// plus agent.updated refresh, the disabled gate, the once-per-streak error
// row with one read per interval, cleanup). GAP-9 sidebar; maps IS-9 (the
// H-TUI group).

const MARKER_PREFIX = "[opencode-v2:tui] roster "

const idleSections: OmoStateSections = {
  agents: { kind: "none" },
  config: { kind: "valid" },
  jobs: { kind: "none" },
  loop: { kind: "none" },
  roster: {
    kind: "rows",
    rows: [
      { label: "zed", model: "m2" },
      { label: "alpha", model: "m1" },
    ],
  },
  sidebar: { enabled: true },
}

const activeSections: OmoStateSections = {
  ...idleSections,
  agents: { kind: "list", agents: [{ name: "sisyphus", status: "busy" }] },
}

function settleInit(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function textsOf(host: ReturnType<typeof createFakeRosterHost>): string[] {
  const claim = host.claims.at(-1)
  return claim === undefined ? [] : fakeNodeTexts(claim.render({ sessionID: "s" }))
}

function registerOn(host: ReturnType<typeof createFakeRosterHost>): () => void {
  return registerSidebarRoster(
    host.context,
    { showOmoToast: () => {} },
    {
      scheduler: host.scheduler,
      notify: (line) => host.lines.push(line),
      loadSolid: async () => createFakeSolidRuntime(),
    },
  )
}

async function checkRosterViewModel(): Promise<void> {
  const idle = sidebarViewFromState(idleSections)
  expect(idle.kind).toBe("idle")
  if (idle.kind !== "idle") throw new Error("unexpected view kind")
  if (idle.roster.kind !== "rows") throw new Error("unexpected roster kind")
  expect(idle.roster.rows.map((row) => row.label)).toEqual(["zed", "alpha"])

  expect(sidebarViewFromState(activeSections).kind).toBe("active")

  const broken = sidebarViewFromState({ ...idleSections, config: { kind: "invalid", messages: ["bad key"] } })
  expect(broken.kind).toBe("broken")
  if (broken.kind !== "broken") throw new Error("unexpected view kind")
  expect(broken.messages).toEqual(["bad key"])

  const nodes = rosterErrorView("omo state unavailable", { error: "red" })
  expect(nodes).toHaveLength(1)
  expect(nodes[0]?.kind).toBe("text")
  expect(nodes[0]?.text).toBe("omo state unavailable")
  expect(nodes[0]?.props["fg"]).toBe("red")
}

async function checkRosterSlot(): Promise<void> {
  const host = createFakeRosterHost({ initial: idleSections })
  const cleanup = registerOn(host)
  await settleInit()
  expect(host.claims).toHaveLength(1)
  expect(host.claims[0]?.append).toBe("sidebar.content")
  expect(host.lines.filter((line) => line.startsWith(MARKER_PREFIX))).toHaveLength(1)
  expect(textsOf(host)).toContain("zed m2")

  host.setSections(activeSections)
  await host.scheduler.advance(1)
  expect(host.claims).toHaveLength(2)
  expect(host.unregisters.count).toBe(1)
  expect(textsOf(host)).toContain("sisyphus busy")

  await host.fireAgentUpdated()
  expect(host.claims).toHaveLength(2)
  expect(host.scheduler.intervals.every((ms) => ms === POLL_INTERVAL_MS)).toBe(true)

  host.failNextState.value = true
  const claimsBeforeFailure = host.claims.length
  await host.scheduler.advance(1)
  expect(textsOf(host).filter((line) => line === "omo state unavailable")).toHaveLength(1)
  expect(host.lines.filter((line) => line.startsWith("[opencode-v2:tui] roster poll failed"))).toHaveLength(1)
  const readsAtFailure = host.stateReads.count
  await host.scheduler.advance(1)
  expect(host.stateReads.count).toBe(readsAtFailure + 1)
  expect(host.claims).toHaveLength(claimsBeforeFailure + 1)

  host.failNextState.value = false
  await host.scheduler.advance(1)
  expect(textsOf(host).filter((line) => line === "omo state unavailable")).toHaveLength(0)

  cleanup()
  expect(host.unregisters.count).toBe(host.claims.length)
  expect(host.scheduler.pending()).toBe(0)
  expect(host.agentUpdatedHandlers.count).toBe(0)

  const disabledHost = createFakeRosterHost({ initial: { ...idleSections, sidebar: { enabled: false } } })
  const disabledCleanup = registerOn(disabledHost)
  await settleInit()
  expect(disabledHost.claims).toHaveLength(0)
  expect(disabledHost.scheduler.pending()).toBe(0)
  disabledCleanup()
}

export const hTuiRosterRows: ParityRow[] = defineGroup("H-TUI-ROSTER", [
  {
    suffix: "VIEW-MODEL",
    title:
      "the sidebar view model maps the omo.state sections onto the V1 computeView kinds with the server-order roster rows and the failure row (plan task 38)",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkRosterViewModel,
  },
  {
    suffix: "SLOT",
    title:
      "the roster registration claims sidebar.content with append, refreshes on the V1 interval and agent.updated, honors the disabled gate and reports a rejected read once per streak (plan task 38)",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkRosterSlot,
  },
])
