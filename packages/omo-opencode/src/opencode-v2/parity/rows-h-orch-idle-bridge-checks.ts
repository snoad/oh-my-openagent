import { expect } from "./bun-test-shim"

import type { Hooks } from "@opencode-ai/plugin"

import {
  hostIdleEdgeBridgeCacheSizeForTesting,
  registerHostIdleEdgeBridge,
  resetHostIdleEdgeBridgeForTesting,
} from "../hooks/host-idle-edge-bridge"
import type { V2Runtime } from "../runtime/stop-v2-runtime"
import { createFakeV2Context } from "./fake-v2-context"
import { unsafeCast } from "./rows-h-orch-background-checks"

// The host idle-edge bridge check bodies of the wave-4 H-ORCH rows (plan
// task 32): the bridge registers standalone over the fake ctx with a
// counting engine event handler and an injected clock, so the rows are
// deterministic and sleep-free; the row ledger lives in
// rows-h-orch-continuation.ts.

const BRIDGE_SESSION = "ses_idle_bridge"

type BridgeHarness = {
  readonly ctx: ReturnType<typeof createFakeV2Context>
  readonly runtime: V2Runtime
  readonly consultations: number[]
  readonly advanceClock: (ms: number) => void
}

function bridgeHarness(): BridgeHarness {
  resetHostIdleEdgeBridgeForTesting()
  const ctx = createFakeV2Context()
  let clock = 0
  const consultations: number[] = []
  const runtime: V2Runtime = {
    directory: "ctx.location.directory",
    engine: unsafeCast<Hooks>({
      event: async () => {
        consultations.push(clock)
      },
    }),
    tracker: { releasedDeps: new Set(), sharedHandles: [] },
    abort: new AbortController(),
    subscriptions: [],
    stop: async () => {},
    stopped: false,
  }
  registerHostIdleEdgeBridge({ ctx, runtime, now: () => clock })
  return {
    ctx,
    runtime,
    consultations,
    advanceClock: (ms: number) => {
      clock += ms
    },
  }
}

async function fireHookEdge(harness: BridgeHarness, sessionID: string = BRIDGE_SESSION): Promise<void> {
  await harness.ctx.__fire("session", "experimental.idle", { sessionID, background: [] })
}

async function fireTranslatedEdge(harness: BridgeHarness, sessionID: string = BRIDGE_SESSION): Promise<void> {
  await harness.runtime.engine.event?.(
    unsafeCast<Parameters<NonNullable<Hooks["event"]>>[0]>({
      event: { type: "session.idle", properties: { sessionID } },
    }),
  )
}

// H-ORCH-IDLE-BRIDGE-SAME-SOURCE (item a): the twin window never suppresses a
// genuine same-source edge: two hook edges of one session 300ms apart consult
// the idle owners twice and two translated edges 300ms apart consult them
// twice as well.
export async function checkIdleBridgeSameSourceDelivers(): Promise<void> {
  // given
  const hookHarness = bridgeHarness()

  // when: two host hook edges 300ms apart
  await fireHookEdge(hookHarness)
  hookHarness.advanceClock(300)
  await fireHookEdge(hookHarness)

  // then
  expect(hookHarness.consultations, "two hook edges 300ms apart consult the owners twice").toEqual([0, 300])

  // given
  const translatedHarness = bridgeHarness()

  // when: two translated edges 300ms apart
  await fireTranslatedEdge(translatedHarness)
  translatedHarness.advanceClock(300)
  await fireTranslatedEdge(translatedHarness)

  // then
  expect(translatedHarness.consultations, "two translated edges 300ms apart consult the owners twice").toEqual([0, 300])
  resetHostIdleEdgeBridgeForTesting()
}

// H-ORCH-IDLE-BRIDGE-TWIN (item b): a translated edge and its host hook twin
// within the window collapse to exactly one owner consultation in either
// order.
export async function checkIdleBridgeTwinsCollapseOnce(): Promise<void> {
  // given
  const translatedFirst = bridgeHarness()

  // when: the translated edge delivers and the hook twin lands 50ms later
  await fireTranslatedEdge(translatedFirst)
  translatedFirst.advanceClock(50)
  await fireHookEdge(translatedFirst)

  // then
  expect(translatedFirst.consultations, "translated then hook twin consults once").toEqual([0])

  // given
  const hookFirst = bridgeHarness()

  // when: the hook dispatches and the translated twin lands 50ms later
  await fireHookEdge(hookFirst)
  hookFirst.advanceClock(50)
  await fireTranslatedEdge(hookFirst)

  // then
  expect(hookFirst.consultations, "hook then translated twin consults once").toEqual([0])
  resetHostIdleEdgeBridgeForTesting()
}

// H-ORCH-IDLE-BRIDGE-TWIN-NO-RECORD (item c): a skipped twin records nothing,
// so the next genuine edge of the first source 300ms after A still delivers;
// pinned for both orders through the consultation identities.
export async function checkIdleBridgeSkippedTwinLeavesNoRecord(): Promise<void> {
  // given
  const hookAFirst = bridgeHarness()

  // when: hook A at 0, its translated twin (skipped) at 50, genuine hook B at 300
  await fireHookEdge(hookAFirst)
  hookAFirst.advanceClock(50)
  await fireTranslatedEdge(hookAFirst)
  hookAFirst.advanceClock(250)
  await fireHookEdge(hookAFirst)

  // then
  expect(hookAFirst.consultations, "the skipped twin left no record: genuine hook B delivers").toEqual([0, 300])

  // given
  const translatedAFirst = bridgeHarness()

  // when: translated A at 0, its hook twin (skipped) at 50, genuine translated B at 300
  await fireTranslatedEdge(translatedAFirst)
  translatedAFirst.advanceClock(50)
  await fireHookEdge(translatedAFirst)
  translatedAFirst.advanceClock(250)
  await fireTranslatedEdge(translatedAFirst)

  // then
  expect(translatedAFirst.consultations, "the mirrored skip leaves no record: genuine translated B delivers").toEqual([
    0, 300,
  ])
  resetHostIdleEdgeBridgeForTesting()
}

// H-ORCH-IDLE-BRIDGE-WINDOW (item d): the twin window expires, so a
// translated edge 600ms after the hook dispatch delivers a second owner
// consultation.
export async function checkIdleBridgeWindowExpires(): Promise<void> {
  // given
  const harness = bridgeHarness()

  // when: a hook edge at 0 and a translated edge past the window at 600
  await fireHookEdge(harness)
  harness.advanceClock(600)
  await fireTranslatedEdge(harness)

  // then
  expect(harness.consultations, "a translated edge after the window delivers").toEqual([0, 600])
  resetHostIdleEdgeBridgeForTesting()
}

// H-ORCH-IDLE-BRIDGE-BOUNDED (item e): 200 hook edges over 200 sessions with
// the clock advancing 100ms per edge deliver every edge while the pruned edge
// cache stays under 20 entries.
export async function checkIdleBridgeCacheBounded(): Promise<void> {
  // given
  const harness = bridgeHarness()

  // when: one genuine hook edge per session, 100ms apart
  for (let index = 0; index < 200; index += 1) {
    await fireHookEdge(harness, `ses_idle_bound_${String(index)}`)
    harness.advanceClock(100)
  }

  // then
  expect(harness.consultations.length, "every genuine hook edge delivered").toBe(200)
  expect(hostIdleEdgeBridgeCacheSizeForTesting(), "the pruned cache stays bounded").toBeLessThan(20)
  resetHostIdleEdgeBridgeForTesting()
}
