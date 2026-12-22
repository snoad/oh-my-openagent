import { describe, expect, it } from "bun:test"

import type { Hooks } from "@opencode-ai/plugin"
import { captureConsoleLines } from "../parity/fake-v2-engine"
import { resetV2HookMarkersForTesting } from "../runtime/hook-markers"
import {
  fixtureEvent,
  fireContextHook,
  partsByMessageKey,
  messageKeyOf,
  mapEqual,
  FIXTURE_USER_TEXT,
} from "./adapt-context-hook.test-support"

// Context hook adapter: the OpenCode 2 `context` payload keys
// messages by id (user/assistant) and by toolCallId (the idless tool message),
// so the V1 messages-transform write-back must never rely on array positions.
// The reorder regression guards the upstream bug class where an index-based
// write-back moved an assistant's reasoning and tool-call parts into a tool
// message (issues #9389 / PR #9391).

describe("registerContextHookAdapter", () => {
  it("round-trips the recorded fixture payload through a passthrough engine unchanged", async () => {
    // given
    const event = fixtureEvent()
    const calls: string[] = []
    const engine: Hooks = {
      "experimental.chat.system.transform": async () => {
        calls.push("system")
      },
      "experimental.chat.messages.transform": async () => {
        calls.push("messages")
      },
      "chat.params": async () => {
        calls.push("params")
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(calls).toEqual(["system", "messages", "params"])
    expect(event.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool"])
    expect(event.messages[0]?.content[0]).toEqual({ type: "text", text: FIXTURE_USER_TEXT })
    expect(event.messages[1]?.content[0]?.["id"]).toBe("call_1")
    expect(event.messages[2]?.content[0]?.["id"]).toBe("call_1")
    expect(mapEqual(partsByMessageKey(fixtureEvent()), partsByMessageKey(event))).toBe(true)
  })

  it("round-trips an inline assistant tool-result part verbatim", async () => {
    // given
    const event = fixtureEvent()
    const assistant = event.messages[1]
    if (assistant === undefined) throw new Error("fixture assistant message missing")
    const inline = {
      type: "tool-result",
      id: "call_1",
      name: "read",
      result: {
        type: "content",
        value: [
          { type: "text", text: "body" },
          { type: "file", uri: "file:///x.png", mime: "image/png", name: "x.png" },
        ],
      },
    }
    assistant.content = [{ type: "tool-call", id: "call_1", name: "read", input: { path: "x" } }, inline]
    const before = partsByMessageKey(event)
    const engine: Hooks = {
      "experimental.chat.messages.transform": async () => {},
    }

    // when
    await fireContextHook(event, engine)

    // then
    const content = event.messages[1]?.content ?? []
    expect(content[1]).toEqual(inline)
    const callIds = content.filter((part) => part["type"] === "tool-call").map((part) => String(part["id"]))
    expect(
      content.filter((part) => part["type"] === "tool-result").every((part) => callIds.includes(String(part["id"]))),
    ).toBe(true)
    expect(mapEqual(before, partsByMessageKey(event))).toBe(true)
  })

  it("round-trips an inline user attachment media part, normalizing text before media", async () => {
    // given
    const event = fixtureEvent()
    const user = event.messages[0]
    if (user === undefined) throw new Error("fixture user message missing")
    const mediaPart = { type: "media", media: { source: { type: "base64", data: "aGk=", mediaType: "image/png" } } }
    const textPart = { type: "text", text: "see this" }
    user.content = [mediaPart, textPart]
    // The write-back emits the text part first, so the keyed snapshot takes
    // that accepted normalization; mapEqual proves every part survives keyed
    // by message id, in no other order.
    const normalized = structuredClone(event)
    normalized.messages[0]?.content.reverse()
    const before = partsByMessageKey(normalized)
    const engine: Hooks = {
      "experimental.chat.messages.transform": async () => {},
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages[0]?.content).toEqual([textPart, mediaPart])
    expect(mapEqual(before, partsByMessageKey(event))).toBe(true)
  })

  it("round-trips a url-source user attachment media part verbatim", async () => {
    // given
    const event = fixtureEvent()
    const user = event.messages[0]
    if (user === undefined) throw new Error("fixture user message missing")
    const mediaPart = {
      type: "media",
      media: { source: { type: "url", url: "file:///tmp/shot.png", mediaType: "image/png" } },
    }
    const textPart = { type: "text", text: "see this" }
    user.content = [textPart, mediaPart]
    const before = partsByMessageKey(event)
    const engine: Hooks = {
      "experimental.chat.messages.transform": async () => {},
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages[0]?.content).toEqual([textPart, mediaPart])
    expect(mapEqual(before, partsByMessageKey(event))).toBe(true)
  })

  it("drops unsupported and empty media parts with metadata-only logs and never throws", async () => {
    // given
    const event = fixtureEvent()
    const user = event.messages[0]
    if (user === undefined) throw new Error("fixture user message missing")
    user.id = "msg_media_adversarial"
    user.content = [
      { type: "media", media: { source: { type: "ref", provider: "openai", id: "asset_1", mediaType: "image/png" } } },
      { type: "media", media: { source: { type: "carrier-pigeon" } } },
      { type: "media", media: { source: { type: "base64", data: "" } } },
      { type: "media", media: { source: { type: "url", url: "file:///tmp/no-mime.png" } } },
      { type: "media", media: { source: { type: "base64", data: "aGk=", mediaType: "image/png" } } },
      { type: "text", text: "still here" },
    ]
    const warns: string[] = []
    const originalWarn = console.warn
    console.warn = (message: string) => {
      warns.push(message)
    }
    const engine: Hooks = {
      "experimental.chat.messages.transform": async () => {},
    }

    try {
      // when
      await fireContextHook(event, engine)
    } finally {
      console.warn = originalWarn
    }

    // then: ref and unknown sources drop (one metadata line per message id),
    // the empty inline stub skips with its own line, the url part (absent
    // mediaType) and the non-empty inline part survive.
    expect(event.messages[0]?.content).toEqual([
      { type: "text", text: "still here" },
      { type: "media", media: { source: { type: "url", url: "file:///tmp/no-mime.png", mediaType: "" } } },
      { type: "media", media: { source: { type: "base64", data: "aGk=", mediaType: "image/png" } } },
    ])
    const mediaWarns = warns.filter((line) => line.includes("[opencode-v2] media part"))
    expect(mediaWarns.length).toBe(2)
    expect(mediaWarns[0]).toContain("source=ref")
    expect(mediaWarns[0]).toContain("mediaType=image/png")
    expect(mediaWarns[0]).not.toContain("aGk=")
    expect(mediaWarns[1]).toContain("empty inline data")
  })

  it("keeps every part on its own message when the engine reorders the V1 output", async () => {
    // given
    const event = fixtureEvent()
    const assistant = event.messages[1]
    if (assistant === undefined) throw new Error("fixture assistant message missing")
    assistant.content = [{ type: "reasoning", text: "step 1" }, ...assistant.content]
    const before = partsByMessageKey(event)
    let reordered: { info: { id: string }; parts: unknown[] }[] = []
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        reordered = [...output.messages].reverse()
        output.messages = reordered
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    const after = partsByMessageKey(event)
    expect(before.get("msg_211437761001Vj9DUJn7sq6dsE")).toEqual(["reasoning:step 1", "tool-call:call_1"])
    expect(before.get("tool:call_1")).toEqual(["tool-result:call_1"])
    expect(mapEqual(before, after)).toBe(true)
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
    ])
    expect(reordered.map((message) => message.info.id)).toEqual([
      "msg_211437761001Vj9DUJn7sq6dsE",
      "msg_21143774c001uPi36BYiKp6jeh",
    ])
    expect(after.get("msg_211437761001Vj9DUJn7sq6dsE")).toEqual(["reasoning:step 1", "tool-call:call_1"])
    expect(after.get("tool:call_1")).toEqual(["tool-result:call_1"])
    expect(after.get("msg_21143774c001uPi36BYiKp6jeh")).toEqual([`text:${FIXTURE_USER_TEXT}`])
  })

  it("lands a V1 filter and appends a synthetic user turn exactly once at the end", async () => {
    // given
    const event = fixtureEvent()
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        const assistant = output.messages.find((message) => message.info.role === "assistant")
        if (assistant === undefined) throw new Error("assistant pair missing in V1 output")
        output.messages = [
          assistant,
          {
            info: {
              id: "msg_synthetic",
              sessionID: event.sessionID,
              role: "user",
              time: { created: 1 },
              agent: event.agent,
              model: { providerID: event.model.providerID, modelID: event.model.id },
            },
            parts: [
              {
                id: "msg_synthetic:0",
                sessionID: event.sessionID,
                messageID: "msg_synthetic",
                type: "text",
                text: "[internal] Continue from the previous assistant state.",
                synthetic: true,
              },
            ],
          },
        ]
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
      "msg_synthetic",
    ])
    expect(event.messages[2]?.content).toEqual([
      { type: "text", text: "[internal] Continue from the previous assistant state." },
    ])
  })

  it("removes the idless tool message when its owning assistant was filtered", async () => {
    // given
    const event = fixtureEvent()
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        const user = output.messages.find((message) => message.info.role === "user")
        if (user === undefined) throw new Error("user pair missing in V1 output")
        output.messages = [user]
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual(["msg_21143774c001uPi36BYiKp6jeh"])
  })

  it("replaces system text parts in order, appends new entries as text parts and keeps non-text parts", async () => {
    // given
    const event = fixtureEvent()
    const nonText = { type: "custom", kind: "image", url: "file:///tmp/cover.png" }
    event.system = [{ type: "text", text: "intro" }, nonText, { type: "text", text: "outro" }]
    const engine: Hooks = {
      "experimental.chat.system.transform": async (_input, output) => {
        output.system = ["intro-v2", "outro-v2", "appended-guidance"]
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.system).toEqual([
      { type: "text", text: "intro-v2" },
      nonText,
      { type: "text", text: "outro-v2" },
      { type: "text", text: "appended-guidance" },
    ])
  })

  it("applies every chat.params entry into event.options", async () => {
    // given
    const event = fixtureEvent()
    event.options = {}
    let seenModel: { id: string; providerID: string } | undefined
    let seenSessionID: string | undefined
    const engine: Hooks = {
      "chat.params": async (input, output) => {
        seenSessionID = input.sessionID
        seenModel = { id: input.model.id, providerID: input.model.providerID }
        output.temperature = 0.4
        output.topP = 0.9
        output.topK = 40
        output.maxOutputTokens = 2048
        output.options.reasoningEffort = "high"
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(seenSessionID).toBe(event.sessionID)
    expect(seenModel).toEqual({ id: "gpt-fake", providerID: "openai" })
    expect(event.options).toEqual({
      temperature: 0.4,
      topP: 0.9,
      topK: 40,
      maxTokens: 2048,
      reasoningEffort: "high",
    })
  })

  it("leaves host options untouched when the params handler changes nothing", async () => {
    // given
    const event = fixtureEvent()
    event.options = { temperature: 0.7 }
    const engine: Hooks = {
      "chat.params": async () => {},
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.options).toEqual({ temperature: 0.7 })
  })

  // The adapter guard contract: a rejecting engine handler degrades to one
  // logged warning and the transform chain continues, so the context hook
  // never aborts the model request it feeds.
  it("keeps the request alive when the system transform handler rejects", async () => {
    // given
    const event = fixtureEvent()
    const systemBefore = structuredClone(event.system)
    event.options = {}
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    const engine: Hooks = {
      "experimental.chat.system.transform": async () => {
        throw new Error("system boom")
      },
      "experimental.chat.messages.transform": async (_input, output) => {
        output.messages = output.messages.slice(0, 1)
      },
      "chat.params": async (_input, output) => {
        output.options.reasoningEffort = "high"
      },
    }
    try {
      // when
      await fireContextHook(event, engine)

      // then
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("[v2-context-hook] experimental.chat.system.transform failed for session")
      expect(warnings[0]).toContain(event.sessionID)
      expect(warnings[0]).toContain("system boom")
      expect(event.system).toEqual(systemBefore)
      expect(event.messages.map((message) => message.role)).toEqual(["user"])
      expect(event.options).toEqual({ reasoningEffort: "high" })
    } finally {
      console.warn = originalWarn
    }
  })

  it("keeps the request alive when the messages transform handler rejects", async () => {
    // given
    const event = fixtureEvent()
    event.system = [{ type: "text", text: "intro" }]
    event.options = {}
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    const engine: Hooks = {
      "experimental.chat.system.transform": async (_input, output) => {
        output.system = ["intro-v2"]
      },
      "experimental.chat.messages.transform": async () => {
        throw new Error("messages boom")
      },
      "chat.params": async (_input, output) => {
        output.temperature = 0.4
      },
    }
    try {
      // when
      await fireContextHook(event, engine)

      // then
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("[v2-context-hook] experimental.chat.messages.transform failed for session")
      expect(warnings[0]).toContain("messages boom")
      expect(event.system).toEqual([{ type: "text", text: "intro-v2" }])
      expect(event.options).toEqual({ temperature: 0.4 })
    } finally {
      console.warn = originalWarn
    }
  })

  it("marks the context hook and all three V1 handlers once per session", async () => {
    // given
    resetV2HookMarkersForTesting()
    const event = fixtureEvent()
    const captured = captureConsoleLines()
    const engine: Hooks = {
      "experimental.chat.system.transform": async () => {},
      "experimental.chat.messages.transform": async () => {},
      "chat.params": async () => {},
    }
    try {
      // when
      await fireContextHook(event, engine)

      // then
      expect(captured.lines).toEqual([
        "[opencode-v2] hook context fired",
        "[opencode-v2] hook experimental.chat.system.transform fired",
        "[opencode-v2] hook experimental.chat.messages.transform fired",
        "[opencode-v2] hook chat.params fired",
      ])
    } finally {
      captured.restore()
    }
  })
})
