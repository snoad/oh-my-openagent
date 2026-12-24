import { describe, expect, it } from "bun:test"

import type { Hooks } from "@opencode-ai/plugin"
import {
  fixtureEvent,
  fireContextHook,
  messageKeyOf,
} from "./adapt-context-hook.test-support"

// Sibling regression file for the inline provider-executed tool-result half
// of the context round trip (owner family lives in adapt-context-hook.test.ts).
// Transform-driven cases: the rebuilt fallback when a v1 engine strips the
// native marker, and the pair-integrity guard that leaves no orphan
// tool-call or tool-result behind in either direction.

describe("registerContextHookAdapter inline tool results", () => {
  it("rebuilds an inline tool result when a v1 engine rewrites the tool part and drops native", async () => {
    // given
    const event = fixtureEvent()
    const assistant = event.messages[1]
    if (assistant === undefined) throw new Error("fixture assistant message missing")
    assistant.content = [
      { type: "tool-call", id: "call_x", name: "read", input: { path: "x" } },
      { type: "tool-result", id: "call_x", name: "read", result: { type: "text", value: "original" } },
    ]
    const warns: string[] = []
    const originalWarn = console.warn
    console.warn = (message: string) => {
      warns.push(message)
    }
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        const assistantMessage = output.messages.find((message) => message.info.role === "assistant")
        if (assistantMessage === undefined) throw new Error("assistant pair missing in V1 output")
        assistantMessage.parts = assistantMessage.parts.map((part) => {
          if (part.type !== "tool" || part.callID !== "call_x") return part
          const metadata = part.metadata as { native?: Record<string, unknown> } | undefined
          if (metadata?.native?.["v2InlineToolResult"] !== true) return part
          return {
            id: part.id,
            sessionID: part.sessionID,
            messageID: part.messageID,
            type: "tool",
            callID: part.callID,
            tool: part.tool,
            state: {
              status: "completed",
              input: {},
              output: "REBUILT-OUTPUT",
              title: part.tool,
              metadata: {},
              time: { start: 0, end: 0 },
            },
          }
        })
      },
    }

    try {
      // when
      await fireContextHook(event, engine)
    } finally {
      console.warn = originalWarn
    }

    // then: the marker lost native, so the result is rebuilt from the rewritten
    // state and the fallback is logged once, metadata only.
    expect(event.messages[1]?.content).toEqual([
      { type: "tool-call", id: "call_x", name: "read", input: { path: "x" }, providerExecuted: false },
      {
        type: "tool-result",
        id: "call_x",
        name: "read",
        result: { type: "content", value: [{ type: "text", text: "REBUILT-OUTPUT" }] },
      },
    ])
    expect(warns.filter((line) => line.includes("[opencode-v2] inline tool result rebuilt")).length).toBe(1)
  })

  it("drops the unpaired inline tool result when a v1 engine filters only the tool-call", async () => {
    // given
    const event = fixtureEvent()
    const assistant = event.messages[1]
    if (assistant === undefined) throw new Error("fixture assistant message missing")
    assistant.content = [
      { type: "tool-call", id: "call_1", name: "read", input: { path: "x" } },
      { type: "tool-result", id: "call_1", name: "read", result: { type: "text", value: "body" } },
    ]
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        const assistantMessage = output.messages.find((message) => message.info.role === "assistant")
        if (assistantMessage === undefined) throw new Error("assistant pair missing in V1 output")
        assistantMessage.parts = assistantMessage.parts.filter((part) => {
          if (part.type !== "tool" || part.callID !== "call_1") return true
          const metadata = part.metadata as { native?: Record<string, unknown> } | undefined
          return metadata?.native?.["v2InlineToolResult"] === true
        })
      },
    }

    // when
    await fireContextHook(event, engine)

    // then: the surviving marker is unpaired, so neither it nor the tool
    // message leaves an orphan behind (no tool-result without a tool-call).
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
    ])
    expect(
      event.messages[1]?.content.filter((part) => part["type"] === "tool-call" || part["type"] === "tool-result"),
    ).toEqual([])
  })

  it("keeps the tool-call when its inline result was filtered and a tool message carries the result", async () => {
    // given
    const event = fixtureEvent()
    const assistant = event.messages[1]
    if (assistant === undefined) throw new Error("fixture assistant message missing")
    assistant.content = [
      { type: "tool-call", id: "call_1", name: "read", input: { path: "x" } },
      { type: "tool-result", id: "call_1", name: "read", result: { type: "text", value: "body" } },
    ]
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        const assistantMessage = output.messages.find((message) => message.info.role === "assistant")
        if (assistantMessage === undefined) throw new Error("assistant pair missing in V1 output")
        assistantMessage.parts = assistantMessage.parts.filter((part) => {
          if (part.type !== "tool") return true
          const metadata = part.metadata as { native?: Record<string, unknown> } | undefined
          return metadata?.native?.["v2InlineToolResult"] !== true
        })
      },
    }

    // when
    await fireContextHook(event, engine)

    // then: the host tool message still carries the call_1 result, so the
    // call survives and the pair stays complete through the tool message.
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
    ])
    expect(event.messages[1]?.content).toEqual([
      { type: "tool-call", id: "call_1", name: "read", input: { path: "x" }, providerExecuted: false },
    ])
    expect(event.messages[2]?.content[0]?.["id"]).toBe("call_1")
  })

  it("never throws on a malformed inline tool-result part and drops the orphan", async () => {
    // given
    const event = fixtureEvent()
    const assistant = event.messages[1]
    if (assistant === undefined) throw new Error("fixture assistant message missing")
    assistant.content = [
      { type: "text", text: "still here" },
      { type: "tool-result", name: 42, result: 42 },
    ]
    const engine: Hooks = {
      "experimental.chat.messages.transform": async () => {},
    }

    // when
    await fireContextHook(event, engine)

    // then: the part without an id never becomes an orphan tool-result.
    expect(event.messages[1]?.content).toEqual([{ type: "text", text: "still here" }])
  })

})
