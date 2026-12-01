import { describe, expect, it } from "bun:test"

import { createSyncEventReplay, loadFixtureContext } from "../parity/fake-v2-event-replay"
import {
  contextEntry,
  expectOutEvent,
  expectTextPart,
  expectToolPart,
  outTypes,
  replayFixture,
} from "./v1-out-event-asserts.test-support"
import { translate } from "./v2-to-v1-events"

// Fixture replays of plan task 14: events-a.jsonl and events-b.jsonl replayed
// through translate with the fake session store advanced between events,
// asserting the emitted V1 sequence including the tool-call lifecycle
// (pending, running, completed) and the final session.idle. The failure-class
// contract lives in v2-to-v1-events-failures.test.ts.

describe("v2-to-v1-events translate", () => {
  it("replays events-a into the V1 sequence with the final session.idle", async () => {
    // given / when: the store advances at delivery and before the terminal status
    const replay = await replayFixture("events-a.jsonl", async (replayInstance, type) => {
      if (type === "session.inbox.delivered") {
        replayInstance.pushContextEntry(contextEntry("context-a.json", 0))
        await replayInstance.fire()
      }
      if (type === "session.step.started") {
        replayInstance.pushContextEntry(contextEntry("context-a.json", 1))
      }
    })
    replay.push({ type: "session.status", data: { sessionID: replay.sessionID, status: { type: "idle" } }, created: 1 })
    await replay.fire()

    // then
    expect(outTypes(replay)).toEqual([
      "session.created",
      "message.updated",
      "message.part.updated",
      "message.updated",
      "message.updated",
      "message.part.updated",
      "message.updated",
      "session.idle",
      "session.status",
    ])
    const created = expectOutEvent(replay.out[0], "session.created").properties
    expect(created.sessionID).toBe("ses_deebc9587ffe8y9bzMdQYuHocr")
    expect(created.info.id).toBe("ses_deebc9587ffe8y9bzMdQYuHocr")
    expect(created.info.title).toBe("v2 capture a")
    expect(created.info.slug).toBe("brave-planet")
    expect(created.info.time.created).toBe(1795585960572)
    const userText = expectTextPart(replay.out[2])
    expect(userText.id).toBe("msg_211436af1001kM6BdKkRZP1eCU:0")
    expect(userText.text).toBe("Reply with exactly: A_FINAL")
    const assistantText = expectTextPart(replay.out[5])
    expect(assistantText.id).toBe("msg_1")
    expect(assistantText.text).toBe("A_FINAL: plain text answer from the v2 fake model")
    const finished = expectOutEvent(replay.out[6], "message.updated").properties.info
    expect(finished.id).toBe("msg_211436c10001NWbR70eQRSWIck")
    expect(finished.role).toBe("assistant")
    expect(finished.finish).toBe("stop")
    expect(finished.cost).toBe(0)
    expect(finished.tokens?.input).toBe(10)
    expect(expectOutEvent(replay.out[7], "session.idle").properties.sessionID).toBe("ses_deebc9587ffe8y9bzMdQYuHocr")
    expect(expectOutEvent(replay.out[8], "session.status").properties.status).toEqual({ type: "idle" })
  })

  it("replays events-b with the pending, running, completed tool-call lifecycle", async () => {
    // given / when
    const replay = await replayFixture("events-b.jsonl", async (replayInstance, type) => {
      if (type === "session.inbox.delivered") {
        replayInstance.pushContextEntry(contextEntry("context-b.json", 0))
        await replayInstance.fire()
      }
      if (type === "session.execution.succeeded") {
        for (const entry of loadFixtureContext("context-b.json").slice(1)) replayInstance.pushContextEntry(entry)
      }
    })
    replay.push({ type: "session.status", data: { sessionID: replay.sessionID, status: { type: "idle" } }, created: 1 })
    await replay.fire()

    // then
    expect(outTypes(replay)).toEqual([
      "session.created",
      "message.updated",
      "message.part.updated",
      "message.updated",
      "message.updated",
      "message.part.updated",
      "message.part.updated",
      "message.part.updated",
      "message.part.updated",
      "message.updated",
      "message.updated",
      "message.part.updated",
      "message.updated",
      "session.idle",
      "session.status",
    ])
    const lifecycle = [replay.out[5], replay.out[6], replay.out[7], replay.out[8]].map((event) => {
      const part = expectToolPart(event)
      return { id: part.id, tool: part.tool, status: part.state.status }
    })
    expect(lifecycle).toEqual([
      { id: "call_1", tool: "read", status: "pending" },
      { id: "call_1", tool: "read", status: "pending" },
      { id: "call_1", tool: "read", status: "running" },
      { id: "call_1", tool: "read", status: "completed" },
    ])
    const completedState = expectToolPart(replay.out[8]).state
    if (completedState.status !== "completed") {
      throw new Error(`expected a completed tool state, got ${completedState.status}`)
    }
    expect(completedState.input).toEqual({ path: "/tmp/oqa-v2-capture.xrswdN/proj/capture-b.txt" })
    expect(completedState.output).toContain("hello v2 capture")
    expect(completedState.title).toBe("read")
    expect(completedState.metadata).toEqual({ truncated: false })
    expect(completedState.time).toEqual({ start: 1795585963898, end: 1795585963913 })
    const toolFinish = expectOutEvent(replay.out[9], "message.updated").properties.info
    expect(toolFinish.finish).toBe("tool-calls")
    const assistantText = expectTextPart(replay.out[11])
    expect(assistantText.id).toBe("msg_2")
    expect(assistantText.text).toBe("B_FINAL: the file says hello v2 capture")
  })

  it("drops unsubscribed and unknown V2 event types with a debug log", () => {
    // given
    const debugs: string[] = []
    const replay = createSyncEventReplay({ debug: (message) => debugs.push(message) })

    // when
    const dropped = [
      ...translate({ type: "session.renamed", data: { sessionID: "s", title: "t" } }, replay.store),
      ...translate({ type: "session.execution.succeeded", data: { sessionID: "s" } }, replay.store),
      ...translate({ type: "session.usage.updated", data: { sessionID: "s" } }, replay.store),
      ...translate({ type: "session.made.up.event", data: { sessionID: "s" } }, replay.store),
    ]

    // then
    expect(dropped).toEqual([])
    expect(debugs.length).toBe(4)
    for (const message of debugs) expect(message).toContain("session.")
  })

  it("drops events whose payload carries no sessionID", () => {
    // given
    const replay = createSyncEventReplay({})

    // when / then
    expect(translate({ type: "session.created", data: {} }, replay.store)).toEqual([])
    expect(
      translate({ type: "session.tool.called", data: { assistantMessageID: "m", id: "c1" } }, replay.store),
    ).toEqual([])
  })
})
