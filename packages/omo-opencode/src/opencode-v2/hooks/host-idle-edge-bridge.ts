import type { Hooks } from "@opencode-ai/plugin"

import type { V2ExperimentalIdleEvent } from "./adapt-idle-continuation"
import { sessionHookTarget } from "./adapt-prompt-hook"
import type { V2RuntimePluginContext } from "../runtime/start-v2-runtime"
import type { V2Runtime } from "../runtime/stop-v2-runtime"

// The host idle-edge bridge (plan task 32): OpenCode 2.4 emits neither
// session.status nor session.idle events, so on the live host the ONLY idle
// edge is the plugin-side experimental.idle session hook, and this bridge
// turns every hook edge into the translated V1 session.idle delivery. The
// bridge guarantees:
// - every genuine hook edge is delivered exactly once: same-source hook edges
//   are never suppressed, however close they arrive;
// - on a host that emits the translated session.idle event as well, the two
//   sources of one edge collapse to one delivery: a hook edge is skipped when
//   a translated delivery passed within TWIN window, and a translated
//   delivery is skipped when a hook dispatch passed within it;
// - a skipped edge records nothing, so the next genuine edge of the other
//   source still delivers, and the window expires, so a twin arriving after
//   it delivers too;
// - the per-source timestamps are pruned on every record, so the module-level
//   cache stays bounded.
// The hook dispatch enters the engine event handler installed before this
// bridge (on the live runtime that is the task-19 budget gate), so the
// per-session idle budget still bounds the synthesized deliveries.

const IDLE_TWIN_WINDOW_MS = 500

const lastHookDispatchAt = new Map<string, number>()
const lastTranslatedDeliveryAt = new Map<string, number>()

export function resetHostIdleEdgeBridgeForTesting(): void {
  lastHookDispatchAt.clear()
  lastTranslatedDeliveryAt.clear()
}

export function hostIdleEdgeBridgeCacheSizeForTesting(): number {
  return lastHookDispatchAt.size + lastTranslatedDeliveryAt.size
}

function pruneExpired(nowMs: number): void {
  for (const [sessionID, seenAt] of lastHookDispatchAt) {
    if (nowMs - seenAt >= IDLE_TWIN_WINDOW_MS) lastHookDispatchAt.delete(sessionID)
  }
  for (const [sessionID, seenAt] of lastTranslatedDeliveryAt) {
    if (nowMs - seenAt >= IDLE_TWIN_WINDOW_MS) lastTranslatedDeliveryAt.delete(sessionID)
  }
}

function seenWithinWindow(seenAt: number | undefined, nowMs: number): boolean {
  return seenAt !== undefined && nowMs - seenAt < IDLE_TWIN_WINDOW_MS
}

export function registerHostIdleEdgeBridge(input: {
  readonly ctx: V2RuntimePluginContext
  readonly runtime: V2Runtime
  readonly now?: () => number
}): void {
  const now = input.now ?? Date.now
  const original = input.runtime.engine.event
  if (typeof original !== "function") return

  // Observation point for translated deliveries only: the hook dispatch below
  // enters through original, so this wrapper never sees its own synthesis.
  const translatedDelivery: NonNullable<Hooks["event"]> = async (delivery) => {
    const event = delivery.event as unknown as { type?: string; properties?: unknown }
    const properties = event.properties as Record<string, unknown> | undefined
    const sessionID = typeof properties?.sessionID === "string" ? properties.sessionID : undefined
    if (event.type === "session.idle" && sessionID !== undefined) {
      const at = now()
      if (seenWithinWindow(lastHookDispatchAt.get(sessionID), at)) return
      pruneExpired(at)
      lastTranslatedDeliveryAt.set(sessionID, at)
    }
    await original?.(delivery)
  }
  input.runtime.engine.event = translatedDelivery

  const hookCtx = sessionHookTarget(input.ctx)
  void hookCtx.session.hook("experimental.idle", (event: V2ExperimentalIdleEvent) => {
    const at = now()
    if (seenWithinWindow(lastTranslatedDeliveryAt.get(event.sessionID), at)) return
    pruneExpired(at)
    lastHookDispatchAt.set(event.sessionID, at)
    void original?.({
      event: { type: "session.idle", properties: { sessionID: event.sessionID } },
    } as Parameters<NonNullable<Hooks["event"]>>[0])
  })
}
