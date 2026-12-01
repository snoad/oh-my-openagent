import { expect } from "./bun-test-shim"

import {
  driveOwnersThroughFixture,
  expectSingleErrorExecution,
  promptDispatches,
  sessionIDOfFixture,
} from "./rows-h-orch-fallback-drive"

// The runtime-fallback check bodies of the wave-4 H-ORCH fallback rows (plan
// task 33): the rate-limit execution fires the runtime-fallback retry exactly
// once across ten host retry statuses plus one synthesized failure, and the
// first-prompt watchdog arms on the translated user message of a silent
// subagent and fires on the injectable test clock exactly once.

async function checkRateLimitClassFiresRuntimeFallbackOnce(): Promise<void> {
  const fixture = "events-fail-429.jsonl"
  const sessionID = sessionIDOfFixture(fixture)
  const drive = await driveOwnersThroughFixture({ sessionID, fixture, runtimeFallback: true, anthropicRecovery: true })
  expectSingleErrorExecution(drive, fixture)
  expect(drive.compacts, "a rate limit never triggers context recovery").toEqual([])
  const dispatches = promptDispatches(drive.calls)
  expect(
    dispatches.length,
    `ten host retry statuses plus one execution failure produce one fallback dispatch, got ${JSON.stringify(drive.calls)}`,
  ).toBe(1)
  expect(dispatches[0]).toBe(`promptAsync:${sessionID}`)
}

async function checkWatchdogFiresOnInjectableScheduler(): Promise<void> {
  const fixture = "events-fail-abort.jsonl"
  const sessionID = sessionIDOfFixture(fixture)
  const drive = await driveOwnersThroughFixture({
    sessionID,
    fixture,
    runtimeFallback: true,
    anthropicRecovery: true,
    subagent: true,
    holdAfter: (event) => {
      if (event.type !== "message.updated") return false
      const info = (event.properties as { info?: { role?: string } }).info
      return info?.role === "user"
    },
  })
  if (drive.advanceWatchdog === undefined || drive.resume === undefined || drive.pending === undefined) {
    throw new Error("the watchdog drive did not hold the failure tail")
  }
  try {
    expect(promptDispatches(drive.calls), "the armed watchdog has not fired while the stream is silent").toEqual([])
    await drive.advanceWatchdog()
    const dispatches = promptDispatches(drive.calls)
    expect(dispatches.length, `one watchdog dispatch for the silent subagent, got ${JSON.stringify(drive.calls)}`).toBe(
      1,
    )
    expect(dispatches[0]).toBe(`promptAsync:${sessionID}`)
    // The fallback timeout may fire later on the virtual clock and abort the
    // pending retry again; the watchdog's own abort is the first abort and it
    // precedes the dispatch.
    expect(drive.calls.indexOf(`abort:${sessionID}`), "the watchdog aborts the silent request").toBeGreaterThan(-1)
    expect(drive.calls.indexOf(`promptAsync:${sessionID}`)).toBeGreaterThan(drive.calls.indexOf(`abort:${sessionID}`))
    await drive.resume()
    expect(
      promptDispatches(drive.calls).length,
      "the host retry statuses and the failure after the watchdog dispatch add no second dispatch",
    ).toBe(1)
  } finally {
    drive.dispose?.()
  }
}

export const hOrchFallbackRuntimeChecks = {
  checkRateLimitClassFiresRuntimeFallbackOnce,
  checkWatchdogFiresOnInjectableScheduler,
}
