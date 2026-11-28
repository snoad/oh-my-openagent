import { expect } from "./bun-test-shim"

import { createAnthropicContextWindowLimitRecoveryHook } from "../../hooks/anthropic-context-window-limit-recovery"
import { createModelFallbackHook } from "../../hooks/model-fallback/hook"
import { createRuntimeFallbackHook } from "../../hooks/runtime-fallback"
import { DEFAULT_CONFIG } from "../../hooks/runtime-fallback/constants"
import { createEventHandler } from "../../plugin/event"
import { setMainSession, subagentSessions, _resetForTesting } from "../../features/claude-code-session-state"
import { SessionCategoryRegistry } from "../../shared/session-category-registry"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import {
  installRuntimeFallbackTestClock,
  restoreRuntimeFallbackTestClock,
} from "../../hooks/runtime-fallback/test-timeout-clock.test-support"
import { createSyncEventReplay, loadFixtureEvents } from "./fake-v2-event-replay"
import {
  asHostValue,
  recordingClient,
  driveEventOnClock,
  settleDispatchesOnClock,
  type OwnerCalls,
} from "./rows-h-orch-fallback-harness"
import type { V1OutEvent } from "../events/v1-out-event"

// The drive harness of the wave-4 H-ORCH fallback rows (plan task 33): one
// recorded host-2.4.1 failure fixture replays through the real translator and
// every resulting V1 event drives the real V1 owner chain (createEventHandler
// with the real model-fallback, runtime-fallback and anthropic-recovery
// hooks). Timers run on the injectable runtime-fallback test clock, never on
// a real timer.

export type OwnerDrive = {
  readonly out: readonly V1OutEvent[]
  readonly calls: OwnerCalls
  readonly compacts: string[]
  readonly pending?: readonly V1OutEvent[]
  readonly advanceWatchdog?: () => Promise<void>
  readonly resume?: () => Promise<void>
  readonly dispose?: () => void
}

export type OwnerOptions = {
  readonly sessionID: string
  readonly fixture: string
  readonly modelFallback?: boolean
  readonly runtimeFallback?: boolean
  readonly anthropicRecovery?: boolean
  readonly subagent?: boolean
  readonly holdAfter?: (event: V1OutEvent, index: number) => boolean
}

export async function driveOwnersThroughFixture(options: OwnerOptions): Promise<OwnerDrive> {
  const replay = createSyncEventReplay({})
  for (const event of loadFixtureEvents(options.fixture)) replay.push(event)
  const calls: OwnerCalls = []
  const client = recordingClient(calls)
  const pluginConfig = asHostValue<Record<string, unknown>>({
    ...(options.modelFallback ? { model_fallback: true } : {}),
    ...(options.runtimeFallback ? { runtime_fallback: { enabled: true } } : {}),
    agents: { sisyphus: { model: "openai/gpt-fake", fallback_models: ["opencode/fallback-fake"] } },
  })
  const runtimeHook =
    options.runtimeFallback === true
      ? createRuntimeFallbackHook(asHostValue({ directory: "/tmp/fake-v2", client }), {
          config: { ...DEFAULT_CONFIG, enabled: true, notify_on_fallback: true },
          pluginConfig: asHostValue(pluginConfig),
        })
      : null
  const compacts: string[] = []
  const anthropicHook =
    options.anthropicRecovery === true
      ? createAnthropicContextWindowLimitRecoveryHook(asHostValue({ directory: "/tmp/fake-v2", client }), {
          pluginConfig: asHostValue(pluginConfig),
          dependencies: {
            executeCompact: async (sessionID: string) => {
              compacts.push(sessionID)
            },
            getLastAssistant: async () => null,
          },
        })
      : null
  const eventHandler = createEventHandler({
    ctx: asHostValue({ directory: "/tmp/fake-v2", client }),
    pluginConfig: asHostValue(pluginConfig),
    firstMessageVariantGate: { markSessionCreated: () => {}, clear: () => {} },
    managers: asHostValue({
      tmuxSessionManager: { onSessionCreated: async () => {}, onSessionDeleted: async () => {} },
      skillMcpManager: { disconnectSession: async () => {} },
    }),
    hooks: asHostValue({
      modelFallback: options.modelFallback === true ? createModelFallbackHook() : null,
      runtimeFallback: runtimeHook,
      anthropicContextWindowLimitRecovery: anthropicHook,
    }),
  })
  if (options.subagent === true) subagentSessions.add(options.sessionID)
  setMainSession(options.sessionID)
  const clock = installRuntimeFallbackTestClock()
  const terminalAdvance = async (): Promise<void> => {
    await clock.advanceBy(400_000)
    await settleDispatchesOnClock(clock, calls)
  }
  const holdIndex =
    options.holdAfter === undefined
      ? -1
      : replay.out.reduce((last, event, index) => (options.holdAfter?.(event, index) === true ? index : last), -1)
  const head = holdIndex >= 0 ? replay.out.slice(0, holdIndex + 1) : replay.out
  const tail = holdIndex >= 0 ? replay.out.slice(holdIndex + 1) : []
  const teardown = (): void => {
    restoreRuntimeFallbackTestClock()
    runtimeHook?.dispose?.()
    anthropicHook?.dispose?.()
    subagentSessions.delete(options.sessionID)
    _resetForTesting()
    releaseAllPromptAsyncReservationsForTesting()
    SessionCategoryRegistry.clear()
  }
  const ownerEventHandler = (input: { event: { type: string; properties?: unknown } }): Promise<void> =>
    eventHandler(input as Parameters<typeof eventHandler>[0])
  for (const event of head) {
    await driveEventOnClock(clock, ownerEventHandler, event)
    await clock.advanceBy(400)
  }
  if (holdIndex >= 0) {
    // The held drive keeps the clock and the module state alive for the
    // caller's closures; dispose() tears them down and is idempotent.
    let disposed = false
    const disposeOnce = (): void => {
      if (disposed) return
      disposed = true
      teardown()
    }
    const resume = async (): Promise<void> => {
      try {
        for (const event of tail) {
          await driveEventOnClock(clock, ownerEventHandler, event)
          await clock.advanceBy(400)
        }
        await terminalAdvance()
      } finally {
        disposeOnce()
      }
    }
    return {
      out: replay.out,
      calls,
      compacts,
      pending: tail,
      advanceWatchdog: terminalAdvance,
      resume,
      dispose: disposeOnce,
    }
  }
  try {
    await terminalAdvance()
  } finally {
    teardown()
  }
  return { out: replay.out, calls, compacts }
}

export function sessionIDOfFixture(fixture: string): string {
  const payload = loadFixtureEvents(fixture)[0]?.data as { sessionID?: string } | undefined
  const sessionID = payload?.sessionID
  if (typeof sessionID !== "string") throw new Error(`fixture ${fixture} carries no sessionID`)
  return sessionID
}

export function promptDispatches(calls: OwnerCalls): string[] {
  return calls.filter((call) => call.startsWith("prompt:") || call.startsWith("promptAsync:"))
}

export function expectSingleErrorExecution(drive: OwnerDrive, fixture: string): void {
  const errors = drive.out.filter((event) => event.type === "session.error")
  expect(errors.length, `${fixture} synthesizes one session.error`).toBe(1)
}
