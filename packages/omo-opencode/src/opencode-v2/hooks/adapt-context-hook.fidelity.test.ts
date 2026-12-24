import { describe, expect, it } from "bun:test"

import type { Hooks } from "@opencode-ai/plugin"
import type { ToolPart } from "@opencode-ai/sdk"
import { fixtureEvent, fireContextHook } from "./adapt-context-hook.test-support"

// Tool fidelity at the context-hook boundary: the write-back must hand the
// model the arguments it sent and the result the host produced, and the V1
// chain must see an errored result as an error state (never "[object
// Object]") and a multi-item content result as its text items. The
// passthrough engine is the control: any change the hook makes under it is a
// fidelity loss the codec itself introduces, not an engine decision.

type EngineEvent = { messages: Array<{ content: Array<Record<string, unknown>> }> }

const VETO_ERROR_RESULT = {
  type: "error",
  value: {
    error: { type: "unknown", message: 'Invalid arguments for tool "shell": command: Missing key' },
    content: [],
  },
}

const MULTI_CONTENT_RESULT = {
  type: "content",
  value: [
    { type: "text", text: "first" },
    { type: "file", mime: "image/png", name: "shot.png", uri: "data:image/png;base64,AAAA" },
  ],
}

const JSON_RESULT = { type: "json", value: { x: 1 } }
const UNKNOWN_SHAPE_RESULT = { type: "carrier-pigeon", value: { digest: "x" } }

function passthroughEngine(): Hooks {
  return { "experimental.chat.messages.transform": async () => {} }
}

function toolCallInputOf(event: EngineEvent): unknown {
  return event.messages[1]?.content[0]?.["input"]
}

function toolResultPartOf(event: EngineEvent): Record<string, unknown> {
  const part = event.messages[2]?.content[0]
  if (part === undefined) throw new Error("fixture tool-result part missing at messages[2].content[0]")
  return part
}

function fixtureResultValue(): unknown {
  return structuredClone(toolResultPartOf(fixtureEvent())["result"])
}

function toolStateOf(output: { messages: Array<{ parts: unknown[] }> }): unknown {
  const tool = output.messages[1]?.parts.find((part): part is ToolPart => part.type === "tool")
  return tool?.state
}

function stateRecordOf(state: unknown): Record<string, unknown> {
  if (typeof state !== "object" || state === null) throw new Error("V1 tool state missing")
  return state as Record<string, unknown>
}

describe("registerContextHookAdapter request fidelity", () => {
  it("keeps the arguments of a completed tool call", async () => {
    // given
    const event = fixtureEvent()
    const sent = structuredClone(toolCallInputOf(event))

    // when
    await fireContextHook(event, passthroughEngine())

    // then
    expect(toolCallInputOf(event)).toEqual(sent)
    expect(toolCallInputOf(event)).toEqual({ path: "/tmp/oqa-v2-capture.xrswdN/proj/capture-b.txt" })
  })

  it("writes tool results of every shape back untouched", async () => {
    // given
    const shapes: { name: string; result: unknown }[] = [
      { name: "fixture text result", result: fixtureResultValue() },
      { name: "multi-item content result", result: MULTI_CONTENT_RESULT },
      { name: "vetoed error result", result: VETO_ERROR_RESULT },
      { name: "json result", result: JSON_RESULT },
      { name: "scalar result", result: 42 },
      { name: "unknown-shape result", result: UNKNOWN_SHAPE_RESULT },
    ]
    const rewritten: string[] = []
    for (const shape of shapes) {
      const event = fixtureEvent()
      toolResultPartOf(event)["result"] = structuredClone(shape.result)
      const recorded = structuredClone(toolResultPartOf(event))

      // when
      await fireContextHook(event, passthroughEngine())

      // then
      try {
        expect(toolResultPartOf(event)).toEqual(recorded)
      } catch (error) {
        rewritten.push(`${shape.name} was rewritten: ${String(error)}`)
      }
    }
    expect(rewritten).toEqual([])
  })

  it("mirrors errored and multi-item results truthfully for the V1 chain", async () => {
    // given
    const captured: unknown[] = []
    const errorEvent = fixtureEvent()
    toolResultPartOf(errorEvent)["result"] = structuredClone(VETO_ERROR_RESULT)

    // when
    await fireContextHook(errorEvent, {
      "experimental.chat.messages.transform": async (_input, output) => {
        captured.push(toolStateOf(output))
      },
    })

    // then
    expect(stateRecordOf(captured[0])["status"]).toBe("error")
    expect(stateRecordOf(captured[0])["error"]).toBe('Invalid arguments for tool "shell": command: Missing key')

    // given
    captured.length = 0
    const contentEvent = fixtureEvent()
    toolResultPartOf(contentEvent)["result"] = structuredClone(MULTI_CONTENT_RESULT)

    // when
    await fireContextHook(contentEvent, {
      "experimental.chat.messages.transform": async (_input, output) => {
        captured.push(toolStateOf(output))
      },
    })

    // then
    expect(stateRecordOf(captured[0])["status"]).toBe("completed")
    expect(stateRecordOf(captured[0])["output"]).toBe("first")
    expect(stateRecordOf(captured[0])["metadata"]).toEqual({ v2Result: MULTI_CONTENT_RESULT })
    expect(stateRecordOf(captured[0])["attachments"]).toEqual([
      {
        id: "call_1:attachment:0",
        sessionID: contentEvent.sessionID,
        messageID: contentEvent.messages[1]?.id,
        type: "file",
        mime: "image/png",
        filename: "shot.png",
        url: "data:image/png;base64,AAAA",
      },
    ])
  })

  it("rewrites a tool result only when the V1 chain changed its text", async () => {
    // given: a completed multi-item result whose output the V1 chain rewrote
    const rewriteEvent = fixtureEvent()
    toolResultPartOf(rewriteEvent)["result"] = structuredClone(MULTI_CONTENT_RESULT)
    const rewriteEngine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        const tool = output.messages[1]?.parts.find((part): part is ToolPart => part.type === "tool")
        if (tool === undefined || tool.state.status !== "completed") {
          throw new Error("completed tool state missing in V1 output")
        }
        tool.state.output = "rewritten output"
      },
    }

    // when
    await fireContextHook(rewriteEvent, rewriteEngine)

    // then: the rebuild keeps the changed text and the file items of the result
    expect(rewriteEvent.messages[2]?.content[0]?.["result"]).toEqual({
      type: "content",
      value: [
        { type: "text", text: "rewritten output" },
        { type: "file", mime: "image/png", name: "shot.png", uri: "data:image/png;base64,AAAA" },
      ],
    })

    // given: an errored result whose error the V1 chain rewrote
    const errorEvent = fixtureEvent()
    toolResultPartOf(errorEvent)["result"] = structuredClone(VETO_ERROR_RESULT)
    const errorEngine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        const tool = output.messages[1]?.parts.find((part): part is ToolPart => part.type === "tool")
        if (tool === undefined || tool.state.status !== "error") {
          throw new Error("errored tool state missing in V1 output")
        }
        tool.state.error = "rewritten error"
      },
    }

    // when
    await fireContextHook(errorEvent, errorEngine)

    // then
    expect(errorEvent.messages[2]?.content[0]?.["result"]).toEqual({ type: "error", value: "rewritten error" })
  })
})
