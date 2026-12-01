import { describe, expect, it } from "bun:test"

import { createSyncEventReplay, loadFixtureEvents } from "../parity/fake-v2-event-replay"
import {
  expectErrorPayload,
  expectOutEvent,
  firstSessionID,
  outTypes,
  replayFixture,
} from "./v1-out-event-asserts.test-support"
import type { V1OutEvent } from "./v1-out-event"
import { translate } from "./v2-to-v1-events"

// Failure-class replays of the task-33 translation contract: every recorded
// host-2.4.1 failure fixture synthesizes exactly one session.error carrying
// the V1 error name the fallback owners branch on, the host's
// session.retry.scheduled becomes the V1 session.status retry, and payloads
// without a structured provider error still drop.

describe("v2-to-v1-events failure classes", () => {
  it("synthesizes exactly one mapped session.error per recorded failure execution", async () => {
    // given / when: step.failed and execution.failed carry the same provider
    // error, so one execution synthesizes one V1 error
    const classes = [
      "events-fail-401.jsonl",
      "events-fail-429.jsonl",
      "events-fail-404-model.jsonl",
      "events-fail-400-overflow.jsonl",
      "events-fail-abort.jsonl",
      "events-fail-500.jsonl",
    ]
    const results: Array<{ name: string; v2Type: string; statusCode: number | undefined }> = []
    for (const fixture of classes) {
      const replay = await replayFixture(fixture, () => {})
      const errors = replay.out.filter((event) => event.type === "session.error")
      expect(errors.length, `${fixture} should synthesize one session.error for the execution`).toBe(1)
      const payload = expectErrorPayload(errors[0] as V1OutEvent)
      const failedPayload = loadFixtureEvents(fixture).find((event) => event.type === "session.execution.failed")
        ?.data as { error?: { message?: string } }
      expect(payload.message).toBe(failedPayload.error?.message)
      results.push({ name: payload.name, v2Type: payload.v2Type, statusCode: payload.statusCode })
    }

    // then: every class lands on the V1 name its owner branch consumes
    expect(results).toEqual([
      { name: "AuthenticationError", v2Type: "provider.auth", statusCode: 401 },
      { name: "RateLimitError", v2Type: "provider.rate-limit", statusCode: 429 },
      { name: "ProviderModelNotFoundError", v2Type: "provider.invalid-request", statusCode: 404 },
      { name: "ContextOverflowError", v2Type: "provider.invalid-request", statusCode: 400 },
      { name: "ProviderConnectionError", v2Type: "provider.transport", statusCode: 200 },
      { name: "UnknownError", v2Type: "provider.internal", statusCode: 500 },
    ])
  })

  it("translates session.retry.scheduled into the V1 session.status retry", () => {
    // given
    const replay = createSyncEventReplay({})

    // when
    const events = translate(
      {
        type: "session.retry.scheduled",
        data: {
          sessionID: "s",
          attempt: 3,
          at: 1795586063994,
          error: { type: "provider.rate-limit", message: "v2-fake-model: rate limited", status: 429 },
        },
      },
      replay.store,
    )

    // then
    expect(events).toEqual([
      {
        type: "session.status",
        properties: {
          sessionID: "s",
          status: { type: "retry", attempt: 3, message: "v2-fake-model: rate limited", next: 1795586063994 },
        },
      },
    ])
    expect(translate({ type: "session.retry.scheduled", data: { sessionID: "s", attempt: 2 } }, replay.store)).toEqual(
      [],
    )
  })

  it("passes the 400-overflow compaction failure through under its own V1-read name", async () => {
    // given / when
    const replay = await replayFixture("events-fail-400-overflow.jsonl", () => {})

    // then: the refresh scheduled by inbox.delivered never fires in this
    // replay (no fire call, empty fake context), so the third message.updated
    // is the step.started assistant patch, after the compaction passthrough;
    // the step failure and the execution failure carry one error, so one
    // execution synthesizes exactly one session.error
    expect(outTypes(replay)).toEqual([
      "session.created",
      "message.updated",
      "message.part.updated",
      "session.compaction.failed",
      "message.updated",
      "session.error",
    ])
    expect(expectOutEvent(replay.out[4], "message.updated").properties.sessionID).toBe(
      firstSessionID(loadFixtureEvents("events-fail-400-overflow.jsonl")),
    )
    const error = expectErrorPayload(replay.out[5])
    expect(error.name).toBe("ContextOverflowError")
    expect(error.v2Type).toBe("provider.invalid-request")
    expect(error.message).toContain("context")
    expect(error.statusCode).toBe(400)
  })

  it("drops a session.step.failed without a provider error object", () => {
    // given
    const debugs: string[] = []
    const replay = createSyncEventReplay({ debug: (message) => debugs.push(message) })

    // when
    const events = translate(
      { type: "session.step.failed", data: { sessionID: "s", assistantMessageID: "m", error: "boom" } },
      replay.store,
    )

    // then
    expect(events).toEqual([])
    expect(debugs).toHaveLength(1)
  })
})
