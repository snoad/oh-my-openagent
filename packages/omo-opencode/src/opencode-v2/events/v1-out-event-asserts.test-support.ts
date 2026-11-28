import type { SessionMessageInfo } from "@opencode/client"
import type { TextPart, ToolPart } from "@opencode-ai/sdk"

import {
  createEventReplay,
  loadFixtureContext,
  loadFixtureEvents,
  type EventReplay,
} from "../parity/fake-v2-event-replay"
import type { V1OutEvent } from "./v1-out-event"
import { isRecord, payloadOf, stringField, type V2IncomingEvent } from "./v2-event-payload"

// Shared replay asserts of the translator test files: the out-event narrowers
// fail with the actual V1OutEvent union member, the mapped error payload
// reader and the fixture replay driver the two suites share.

export function expectOutEvent<T extends V1OutEvent["type"]>(
  event: V1OutEvent | undefined,
  type: T,
): Extract<V1OutEvent, { type: T }> {
  if (event === undefined || event.type !== type)
    throw new Error(`expected a ${type} event, got ${String(event?.type)}`)
  return event as Extract<V1OutEvent, { type: T }>
}

export function expectTextPart(event: V1OutEvent): TextPart {
  const part = expectOutEvent(event, "message.part.updated").properties.part
  if (part.type !== "text") throw new Error(`expected a text part, got ${part.type}`)
  return part
}

export function expectToolPart(event: V1OutEvent): ToolPart {
  const part = expectOutEvent(event, "message.part.updated").properties.part
  if (part.type !== "tool") throw new Error(`expected a tool part, got ${part.type}`)
  return part
}

export function expectErrorPayload(event: V1OutEvent): {
  name: string
  message: string
  v2Type: string
  statusCode: number | undefined
} {
  const error = expectOutEvent(event, "session.error").properties.error
  if (!isRecord(error) || typeof error.name !== "string" || typeof error.message !== "string") {
    throw new Error("expected a mapped session.error payload with a V1 error name")
  }
  const v2 = isRecord(error.data) && isRecord(error.data.v2) ? error.data.v2 : undefined
  if (v2 === undefined || typeof v2.type !== "string") {
    throw new Error("expected the mapped payload to keep the raw V2 error under data.v2")
  }
  return {
    name: error.name,
    message: error.message,
    v2Type: v2.type,
    statusCode: typeof error.statusCode === "number" ? error.statusCode : undefined,
  }
}

export function contextEntry(name: string, index: number): SessionMessageInfo {
  const entry = loadFixtureContext(name)[index]
  if (entry === undefined) throw new Error(`fixture ${name} has no context entry at index ${String(index)}`)
  return entry
}

export function firstSessionID(events: readonly V2IncomingEvent[]): string {
  const payload = payloadOf(events[0] ?? { type: "missing" })
  const sessionID = payload === undefined ? undefined : stringField(payload, "sessionID")
  if (sessionID === undefined) throw new Error("the first fixture event carries no sessionID")
  return sessionID
}

export function outTypes(replay: EventReplay): string[] {
  return replay.out.map((event) => event.type)
}

export async function replayFixture(
  name: string,
  advance: (replay: EventReplay, type: string) => Promise<void> | void,
) {
  const events = loadFixtureEvents(name)
  const replay = await createEventReplay({ sessionID: firstSessionID(events) })
  for (const event of events) {
    replay.push(event)
    await advance(replay, event.type)
  }
  return replay
}
