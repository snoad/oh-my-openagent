import { expect } from "./bun-test-shim"

import {
  driveOwnersThroughFixture,
  expectSingleErrorExecution,
  promptDispatches,
  sessionIDOfFixture,
} from "./rows-h-orch-fallback-drive"

// The model-fallback and context-recovery check bodies of the wave-4 H-ORCH
// fallback rows (plan task 33): each recorded host-2.4.1 failure fixture
// drives the real V1 owner chain and the mapped V1 error name triggers its
// V1 path exactly once per execution. rows-h-orch-fallback.ts holds the
// ledger; the runtime-fallback class checks live in
// rows-h-orch-fallback-runtime-checks.ts.

async function checkAuthClassFiresModelFallbackOnce(): Promise<void> {
  const fixture = "events-fail-401.jsonl"
  const sessionID = sessionIDOfFixture(fixture)
  const drive = await driveOwnersThroughFixture({ sessionID, fixture, modelFallback: true, anthropicRecovery: true })
  expectSingleErrorExecution(drive, fixture)
  expect(drive.compacts, "a 401 never triggers context recovery").toEqual([])
  expect(
    promptDispatches(drive.calls),
    "the mapped AuthenticationError advances the model-fallback chain exactly once per execution",
  ).toEqual([`promptAsync:${sessionID}`])
  expect(drive.calls.filter((call) => call.startsWith("abort:"))).toEqual([`abort:${sessionID}`])
}

async function checkModelNotFoundClassFiresModelFallbackOnce(): Promise<void> {
  const fixture = "events-fail-404-model.jsonl"
  const sessionID = sessionIDOfFixture(fixture)
  const drive = await driveOwnersThroughFixture({ sessionID, fixture, modelFallback: true, anthropicRecovery: true })
  expectSingleErrorExecution(drive, fixture)
  expect(
    promptDispatches(drive.calls),
    "the mapped ProviderModelNotFoundError advances the model-fallback chain exactly once",
  ).toEqual([`promptAsync:${sessionID}`])
}

async function checkOverflowClassRunsRecoveryOnce(): Promise<void> {
  const fixture = "events-fail-400-overflow.jsonl"
  const sessionID = sessionIDOfFixture(fixture)
  const drive = await driveOwnersThroughFixture({ sessionID, fixture, anthropicRecovery: true })
  expectSingleErrorExecution(drive, fixture)
  expect(drive.compacts, "the context-overflow recovery compacts the session exactly once").toEqual([sessionID])
  expect(promptDispatches(drive.calls), "neither fallback system retries a context overflow").toEqual([])
  expect(drive.calls.filter((call) => call === "toast:Context Limit Hit").length).toBe(1)
}

async function checkTransportClassFiresModelFallbackOnce(): Promise<void> {
  const fixture = "events-fail-abort.jsonl"
  const sessionID = sessionIDOfFixture(fixture)
  const drive = await driveOwnersThroughFixture({ sessionID, fixture, modelFallback: true, anthropicRecovery: true })
  expectSingleErrorExecution(drive, fixture)
  expect(
    promptDispatches(drive.calls),
    "the mapped ProviderConnectionError advances the model-fallback chain exactly once; the host retry statuses add none",
  ).toEqual([`promptAsync:${sessionID}`])
}

export const hOrchFallbackOwnerChecks = {
  checkAuthClassFiresModelFallbackOnce,
  checkModelNotFoundClassFiresModelFallbackOnce,
  checkOverflowClassRunsRecoveryOnce,
  checkTransportClassFiresModelFallbackOnce,
}
