import { describe, expect, it } from "bun:test"

import { POLL_INTERVAL_MS } from "../../features/tui-sidebar/constants"
import type { OmoStateSections } from "../rpc/contract"
import {
  createFakeRosterHost,
  createFakeSolidRuntime,
  fakeNodeTexts,
  type FakeRosterHost,
} from "../parity/fake-v2-tui-roster-host"
import type { RosterSolidRuntime } from "./roster-types"
import { registerSidebarRoster } from "./sidebar-roster"
import type { TuiModuleDeps } from "./module-list"

const MARKER_PREFIX = "[opencode-v2:tui] roster "

const deps: TuiModuleDeps = { showOmoToast: () => {} }

const fakeSolid: RosterSolidRuntime = createFakeSolidRuntime()

function settleInit(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function isMarkerObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function rosterMarkers(lines: readonly string[]): Array<Record<string, unknown>> {
  return lines
    .filter((line) => line.startsWith(MARKER_PREFIX))
    .map((line) => {
      const parsed: unknown = JSON.parse(line.slice(MARKER_PREFIX.length))
      if (!isMarkerObject(parsed)) throw new Error("roster marker is not an object")
      return parsed
    })
}

function registerModule(
  host: FakeRosterHost,
  loadSolid: () => Promise<RosterSolidRuntime | undefined> = async () => fakeSolid,
): () => void {
  return registerSidebarRoster(host.context, deps, {
    scheduler: host.scheduler,
    notify: (line) => host.lines.push(line),
    loadSolid,
  })
}

function renderedTexts(host: FakeRosterHost): string[] {
  const claim = host.claims.at(-1)
  if (claim === undefined) return []
  return fakeNodeTexts(claim.render({ sessionID: "s" }))
}

const activeSections: OmoStateSections = {
  agents: { kind: "list", agents: [{ name: "sisyphus", status: "busy" }] },
  config: { kind: "valid" },
  jobs: { kind: "none" },
  loop: { kind: "none" },
  roster: { kind: "rows", rows: [{ label: "sisyphus", model: "glm" }] },
  sidebar: { enabled: true },
}

describe("sidebar roster registration", () => {
  it("#given an idle roster state #when the module registers #then one claim appends sidebar.content and the rows render in the server order", async () => {
    // given
    const host = createFakeRosterHost({
      initial: {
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
      },
    })

    // when
    const cleanup = registerModule(host)
    await settleInit()

    // then: the marker carries the slot, the placement and the first view kind
    expect(host.claims).toHaveLength(1)
    expect(host.claims[0]?.append).toBe("sidebar.content")
    const markers = rosterMarkers(host.lines)
    expect(markers).toHaveLength(1)
    expect(markers[0]?.registered).toBe(true)
    expect(markers[0]?.slot).toBe("sidebar.content")
    expect(markers[0]?.placement).toBe("append")
    expect(markers[0]?.mode).toBe("idle")
    // and the materialized tree keeps the server's resolveRoster order verbatim
    const texts = renderedTexts(host)
    expect(texts).toContain("zed m2")
    expect(texts).toContain("alpha m1")
    expect(texts.indexOf("zed m2")).toBeLessThan(texts.indexOf("alpha m1"))
    cleanup()
  })

  it("#given a changed state #when the poll interval fires #then the claim is re-registered once with the new view", async () => {
    // given
    const host = createFakeRosterHost()
    const cleanup = registerModule(host)
    await settleInit()

    // when
    host.setSections(activeSections)
    await host.scheduler.advance(1)

    // then
    expect(host.claims).toHaveLength(2)
    expect(host.unregisters.count).toBe(1)
    expect(renderedTexts(host)).toContain("sisyphus busy")
    expect(host.scheduler.intervals.every((ms) => ms === POLL_INTERVAL_MS)).toBe(true)
    cleanup()
  })

  it("#given an unchanged state #when the poll interval fires #then the claim stays and exactly one read happened", async () => {
    // given
    const host = createFakeRosterHost()
    const cleanup = registerModule(host)
    await settleInit()
    const readsAfterInit = host.stateReads.count

    // when
    await host.scheduler.advance(1)

    // then
    expect(host.claims).toHaveLength(1)
    expect(host.unregisters.count).toBe(0)
    expect(host.stateReads.count).toBe(readsAfterInit + 1)
    cleanup()
  })

  it("#given a changed state #when the agent cache fires agent.updated #then the state is re-read and the claim re-registers", async () => {
    // given
    const host = createFakeRosterHost()
    const cleanup = registerModule(host)
    await settleInit()

    // when
    host.setSections(activeSections)
    await host.fireAgentUpdated()

    // then
    expect(host.claims).toHaveLength(2)
    expect(host.unregisters.count).toBe(1)
    expect(renderedTexts(host)).toContain("sisyphus busy")
    cleanup()
  })

  it("#given an unchanged state #when the agent cache fires agent.updated #then nothing re-registers", async () => {
    // given
    const host = createFakeRosterHost()
    const cleanup = registerModule(host)
    await settleInit()

    // when
    await host.fireAgentUpdated()

    // then
    expect(host.claims).toHaveLength(1)
    expect(host.unregisters.count).toBe(0)
    cleanup()
  })

  it("#given a server that disabled the sidebar #when the module registers #then nothing claims, the marker reports the reason and no poll starts", async () => {
    // given
    const host = createFakeRosterHost({
      initial: {
        agents: { kind: "none" },
        config: { kind: "valid" },
        jobs: { kind: "none" },
        loop: { kind: "none" },
        roster: { kind: "rows", rows: [{ label: "sisyphus", model: "glm" }] },
        sidebar: { enabled: false },
      },
    })

    // when
    const cleanup = registerModule(host)
    await settleInit()

    // then
    expect(host.claims).toHaveLength(0)
    expect(host.scheduler.pending()).toBe(0)
    const markers = rosterMarkers(host.lines)
    expect(markers).toHaveLength(1)
    expect(markers[0]?.registered).toBe(false)
    expect(markers[0]?.reason).toBe("sidebar-disabled")
    // and the cleanup of a module that registered nothing is a repeatable no-op
    cleanup()
    cleanup()
  })

  it("#given a rejected state read after registration #when the poll ticks #then one error row carries the failure once with one read per interval", async () => {
    // given
    const host = createFakeRosterHost()
    const cleanup = registerModule(host)
    await settleInit()
    host.failNextState.value = true

    // when: the first failing tick
    await host.scheduler.advance(1)

    // then: the error row renders, the failure logs once and the poll keeps its interval
    const textsAfterFirstFailure = renderedTexts(host)
    expect(textsAfterFirstFailure.filter((line) => line === "omo state unavailable")).toHaveLength(1)
    expect(host.lines.filter((line) => line.startsWith("[opencode-v2:tui] roster poll failed"))).toHaveLength(1)
    expect(host.scheduler.pending()).toBe(1)
    const readsAfterFirstTick = host.stateReads.count

    // when: the same failure repeats on the next tick
    await host.scheduler.advance(1)

    // then: no tight loop, no duplicate error row, no duplicate failure line
    expect(host.stateReads.count).toBe(readsAfterFirstTick + 1)
    expect(host.claims).toHaveLength(2)
    expect(renderedTexts(host).filter((line) => line === "omo state unavailable")).toHaveLength(1)
    expect(host.lines.filter((line) => line.startsWith("[opencode-v2:tui] roster poll failed"))).toHaveLength(1)
    cleanup()
  })

  it("#given a recovery after failures #when a read succeeds #then the error row is gone and one recovery line logs", async () => {
    // given
    const host = createFakeRosterHost()
    const cleanup = registerModule(host)
    await settleInit()
    host.failNextState.value = true
    await host.scheduler.advance(1)
    await host.scheduler.advance(1)
    host.failNextState.value = false

    // when
    await host.scheduler.advance(1)

    // then
    expect(renderedTexts(host).filter((line) => line === "omo state unavailable")).toHaveLength(0)
    const recoveryLines = host.lines.filter((line) => line.startsWith("[opencode-v2:tui] roster poll recovered"))
    expect(recoveryLines).toHaveLength(1)
    expect(recoveryLines.at(0)).toContain("(2 in a row)")
    cleanup()
  })

  it("#given a registered module #when cleanup runs #then the slot unregisters, the poll stops and the data handler unsubscribes", async () => {
    // given
    const host = createFakeRosterHost()
    const cleanup = registerModule(host)
    await settleInit()

    // when
    cleanup()
    cleanup()

    // then
    expect(host.unregisters.count).toBe(1)
    expect(host.scheduler.pending()).toBe(0)
    expect(host.agentUpdatedHandlers.count).toBe(0)
    const readsAtCleanup = host.stateReads.count
    host.setSections(activeSections)
    await host.fireAgentUpdated()
    expect(host.stateReads.count).toBe(readsAtCleanup)
    expect(host.claims).toHaveLength(1)
  })

  it("#given a host without a slot ui #when the module registers #then the marker reports slot-unavailable and nothing claims", async () => {
    // given
    const host = createFakeRosterHost({ withoutSlot: true })

    // when
    const cleanup = registerModule(host)
    await settleInit()

    // then
    expect(host.claims).toHaveLength(0)
    expect(host.scheduler.pending()).toBe(0)
    const markers = rosterMarkers(host.lines)
    expect(markers).toHaveLength(1)
    expect(markers[0]?.registered).toBe(false)
    expect(markers[0]?.reason).toBe("slot-unavailable")
    cleanup()
  })

  it("#given a host whose solid runtime is unavailable #when the module registers #then the marker reports solid-unavailable and nothing claims", async () => {
    // given
    const host = createFakeRosterHost()

    // when
    const cleanup = registerModule(host, async () => undefined)
    await settleInit()

    // then
    expect(host.claims).toHaveLength(0)
    expect(host.scheduler.pending()).toBe(0)
    const markers = rosterMarkers(host.lines)
    expect(markers).toHaveLength(1)
    expect(markers[0]?.registered).toBe(false)
    expect(markers[0]?.reason).toBe("solid-unavailable")
    cleanup()
  })

  it("#given the first state read rejects #when the module registers #then the marker reports state-unavailable, nothing claims and no poll starts", async () => {
    // given
    const host = createFakeRosterHost()
    host.failNextState.value = true

    // when
    const cleanup = registerModule(host)
    await settleInit()

    // then
    expect(host.stateReads.count).toBe(1)
    expect(host.claims).toHaveLength(0)
    expect(host.scheduler.pending()).toBe(0)
    const markers = rosterMarkers(host.lines)
    expect(markers).toHaveLength(1)
    expect(markers[0]?.registered).toBe(false)
    expect(markers[0]?.reason).toBe("state-unavailable")
    cleanup()
  })

  it("#given a host without a client #when the module registers #then the marker reports client-unavailable before any read", async () => {
    // given
    const host = createFakeRosterHost({ withoutClient: true })

    // when
    const cleanup = registerModule(host)
    await settleInit()

    // then
    expect(host.stateReads.count).toBe(0)
    expect(host.claims).toHaveLength(0)
    expect(host.scheduler.pending()).toBe(0)
    const markers = rosterMarkers(host.lines)
    expect(markers).toHaveLength(1)
    expect(markers[0]?.registered).toBe(false)
    expect(markers[0]?.reason).toBe("client-unavailable")
    cleanup()
  })
})
