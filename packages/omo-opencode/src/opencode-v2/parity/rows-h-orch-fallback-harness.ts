import { installRuntimeFallbackTestClock } from "../../hooks/runtime-fallback/test-timeout-clock.test-support"
import type { V1OutEvent } from "../events/v1-out-event"

// Shared harness pieces of the wave-4 H-ORCH fallback drive (plan task 33):
// the recording client factory and the clock-drain helpers. The
// prompt-async gate settles captured-clock timers, so the V1 owner drive and
// the injectable test clock advance concurrently.

export type OwnerCalls = string[]

// The V1 owner factories type their inputs against the host surfaces; the
// drive feeds structural test doubles, so the seam widening lives in this
// one helper (the rows files use the same widening for engine hooks).
export function asHostValue<T>(value: unknown): T {
  return value as T
}

export function recordingClient(calls: OwnerCalls): Record<string, unknown> {
  return {
    session: {
      abort: async (input: { path: { id: string } }) => {
        calls.push(`abort:${input.path.id}`)
        return {}
      },
      prompt: async (input: { path: { id: string } }) => {
        calls.push(`prompt:${input.path.id}`)
        return {}
      },
      promptAsync: async (input: { path: { id: string } }) => {
        calls.push(`promptAsync:${input.path.id}`)
        return {}
      },
      messages: async () => ({
        data: [
          {
            info: {
              role: "assistant",
              agent: "sisyphus",
              providerID: "openai",
              modelID: "gpt-fake",
              finish: "stop",
              time: { created: 1, completed: 2 },
            },
          },
        ],
      }),
      status: async () => ({ data: { type: "idle" } }),
    },
    tui: {
      showToast: async (input?: { body?: { title?: string } }) => {
        calls.push(`toast:${input?.body?.title ?? ""}`)
        return {}
      },
    },
  }
}

type OwnerTestClock = ReturnType<typeof installRuntimeFallbackTestClock>

// The prompt-async gate settles a captured-clock timer before it dispatches,
// so the handler await and the clock must advance concurrently; a serial
// await would deadlock. 240 ticks bound the virtual wait per event.
export async function driveEventOnClock(
  clock: OwnerTestClock,
  eventHandler: (input: { event: { type: string; properties?: unknown } }) => Promise<void>,
  event: V1OutEvent,
): Promise<void> {
  const done = eventHandler({ event: { type: event.type, properties: event.properties } }).then(
    () => true,
    () => true,
  )
  for (let tick = 0; tick < 240; tick += 1) {
    if (await Promise.race([done, Promise.resolve(false)])) return
    await clock.advanceBy(50)
  }
  throw new Error(`the V1 owner drive stalled on ${event.type}`)
}

// After the terminal clock advance, the dispatched fallback may still sit on
// its own captured settle timer; advance until the recorded calls stop
// moving for two consecutive ticks (bounded).
export async function settleDispatchesOnClock(clock: OwnerTestClock, calls: string[]): Promise<void> {
  let stableTicks = 0
  for (let tick = 0; tick < 80 && stableTicks < 2; tick += 1) {
    const before = calls.length
    await clock.advanceBy(500)
    if (calls.length === before) stableTicks += 1
    else stableTicks = 0
  }
}
