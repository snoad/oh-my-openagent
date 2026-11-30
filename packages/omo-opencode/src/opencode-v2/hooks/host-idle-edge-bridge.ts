import type { Hooks } from "@opencode-ai/plugin"

import type { V2ExperimentalIdleEvent } from "./adapt-idle-continuation"
import { sessionHookTarget } from "./adapt-prompt-hook"
import type { V2RuntimePluginContext } from "../runtime/start-v2-runtime"
import type { V2Runtime } from "../runtime/stop-v2-runtime"

// The host idle-edge bridge (plan task 32): OpenCode 2.4 emits neither
// session.status nor session.idle events, so the translated V1 session.idle
// edge never fires on the live host and every idle continuation owner
// (boulder todo continuation, goal, unstable-agent babysitter) starves. The
// live host DOES fire the plugin-side experimental.idle session hook for the
// same edge. The bridge turns that hook into the V1 idle edge by dispatching
// the translated event into the engine, while a host that emits the status
// events keeps the task-19 semantics: an already-delivered translated edge
// suppresses the hook dispatch for the same edge window, so owners consult
// exactly once per edge either way. The dispatch re-enters the gated engine
// event, so the per-session idle budget of task 19 still bounds it.

const EDGE_DEDUPE_WINDOW_MS = 1500

const recentEventEdges = new Map<string, number>()

export function resetHostIdleEdgeBridgeForTesting(): void {
  recentEventEdges.clear()
}

function edgeSeenRecently(sessionID: string, now: number): boolean {
  const seenAt = recentEventEdges.get(sessionID)
  return seenAt !== undefined && now - seenAt < EDGE_DEDUPE_WINDOW_MS
}

export function registerHostIdleEdgeBridge(input: {
  readonly ctx: V2RuntimePluginContext
  readonly runtime: V2Runtime
}): void {
  const original = input.runtime.engine.event
  if (typeof original !== "function") return
  const gated: NonNullable<Hooks["event"]> = async (delivery) => {
    const event = delivery.event as unknown as { type?: string; properties?: unknown }
    const properties = event.properties as Record<string, unknown> | undefined
    const sessionID = typeof properties?.sessionID === "string" ? properties.sessionID : undefined
    if (event.type === "session.idle" && sessionID !== undefined) {
      recentEventEdges.set(sessionID, Date.now())
    }
    await original?.(delivery)
  }
  input.runtime.engine.event = gated

  const hookCtx = sessionHookTarget(input.ctx)
  void hookCtx.session.hook("experimental.idle", (event: V2ExperimentalIdleEvent) => {
    const now = Date.now()
    if (edgeSeenRecently(event.sessionID, now)) return
    recentEventEdges.set(event.sessionID, now)
    void input.runtime.engine.event?.({
      event: { type: "session.idle", properties: { sessionID: event.sessionID } },
    } as Parameters<NonNullable<Hooks["event"]>>[0])
  })
}
