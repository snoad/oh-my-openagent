import { describe, expect, it } from "bun:test"

import type { Hooks } from "@opencode-ai/plugin"
import { TeamModeConfigSchema } from "../../config/schema/team-mode"
import { createTeamModeStatusInjector } from "../../hooks/team-mode-status-injector/hook"
import { createMessagesTransformHandler } from "../../plugin/messages-transform"
import { fixtureEvent, fireContextHook, messageKeyOf } from "./adapt-context-hook.test-support"

// A message a transform hook adds to the V1 output must be a complete V1
// message: the OpenCode 2 write-back keys messages by id and reads info.time,
// so a message without them dies with "undefined is not an object
// (evaluating 'message.info.time.created')". Presence and content only here;
// the landed position is a separate regression.

describe("registerContextHookAdapter added messages", () => {
  it("lands the team-mode status note without throwing", async () => {
    // given
    const event = fixtureEvent()
    const userMessage = event.messages[0]
    if (userMessage === undefined) throw new Error("fixture user message missing")
    userMessage.content = [{ type: "text", text: "team mode: audit this repository" }]
    const engine: Hooks = {
      "experimental.chat.messages.transform": createMessagesTransformHandler({
        hooks: {
          teamModeStatusInjector: createTeamModeStatusInjector(TeamModeConfigSchema.parse({ enabled: true })),
        },
      }),
    }

    // when
    await fireContextHook(event, engine)

    // then
    const injectedId = `${event.sessionID}_team_mode_status`
    expect(event.messages.map((message) => messageKeyOf(message))).toContain(injectedId)
    expect(event.messages.find((message) => message.id === injectedId)).toMatchObject({
      role: "user",
      content: [{ type: "text", text: expect.stringContaining('<team_mode_status enabled="true">') }],
    })
  })
})

// The landed position is its own contract: on V1 the three injector hooks
// splice their note before the latest user message (or unshift parent context
// to the front), so an added message must land immediately before the host
// message that owns the nearest later output message present in the host
// payload. Appending everything at the end moved a team or monitor note after
// the prompt it qualifies. Host messages are never moved.

type MessagesTransformOutput = Parameters<NonNullable<Hooks["experimental.chat.messages.transform"]>>[1]
type AddedMessage = MessagesTransformOutput["messages"][number]

function addedUser(id: string, text: string): AddedMessage {
  const source = fixtureEvent()
  return {
    info: {
      id,
      sessionID: source.sessionID,
      role: "user",
      time: { created: 1 },
      agent: source.agent,
      model: { providerID: source.model.providerID, modelID: source.model.id },
    },
    parts: [
      {
        id: `${id}_text`,
        sessionID: source.sessionID,
        messageID: id,
        type: "text",
        text,
        synthetic: true,
      },
    ],
  }
}

describe("registerContextHookAdapter added message position", () => {
  it("lands the team-mode status note before the latest user message", async () => {
    // given
    const event = fixtureEvent()
    const userMessage = event.messages[0]
    if (userMessage === undefined) throw new Error("fixture user message missing")
    userMessage.content = [{ type: "text", text: "team mode: audit this repository" }]
    const engine: Hooks = {
      "experimental.chat.messages.transform": createMessagesTransformHandler({
        hooks: {
          teamModeStatusInjector: createTeamModeStatusInjector(TeamModeConfigSchema.parse({ enabled: true })),
        },
      }),
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      `${event.sessionID}_team_mode_status`,
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
    ])
  })

  it("lands a message added in front before the host message that follows it", async () => {
    // given
    const event = fixtureEvent()
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        output.messages = [addedUser("msg_added_front", "front"), ...output.messages]
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_added_front",
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
    ])
  })

  it("lands a message added between two host messages before the later one", async () => {
    // given
    const event = fixtureEvent()
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        output.messages = [output.messages[0], addedUser("msg_added_mid", "mid"), ...output.messages.slice(1)]
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_added_mid",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
    ])
  })

  it("keeps several added messages in output order before the same host message", async () => {
    // given
    const event = fixtureEvent()
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        output.messages = [addedUser("msg_added_a", "a"), addedUser("msg_added_b", "b"), ...output.messages]
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_added_a",
      "msg_added_b",
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
    ])
  })

  it("appends a trailing added message after the tool results of its assistant", async () => {
    // given
    const event = fixtureEvent()
    const engine: Hooks = {
      "experimental.chat.messages.transform": async (_input, output) => {
        output.messages = [...output.messages, addedUser("msg_added_tail", "tail")]
      },
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
      "msg_added_tail",
    ])
  })

  it("keeps a multi-turn history in order and lands the note before the latest user message", async () => {
    // given
    const event = fixtureEvent()
    const user1 = event.messages[0]
    const assistant1 = event.messages[1]
    const tool1 = event.messages[2]
    if (user1 === undefined || assistant1 === undefined || tool1 === undefined) {
      throw new Error("fixture messages missing")
    }
    user1.content = [{ type: "text", text: "first turn" }]
    const user2 = structuredClone(user1)
    user2.id = "msg_turn2_user"
    user2.content = [{ type: "text", text: "team mode: audit this repository" }]
    const assistant2 = structuredClone(assistant1)
    assistant2.id = "msg_turn2_assistant"
    const call2 = assistant2.content.find((part) => part["type"] === "tool-call")
    if (call2 === undefined) throw new Error("fixture tool-call part missing")
    call2["id"] = "call_2"
    const tool2 = structuredClone(tool1)
    const result2 = tool2.content.find((part) => part["type"] === "tool-result")
    if (result2 === undefined) throw new Error("fixture tool-result part missing")
    result2["id"] = "call_2"
    event.messages.push(user2, assistant2, tool2)
    const engine: Hooks = {
      "experimental.chat.messages.transform": createMessagesTransformHandler({
        hooks: {
          teamModeStatusInjector: createTeamModeStatusInjector(TeamModeConfigSchema.parse({ enabled: true })),
        },
      }),
    }

    // when
    await fireContextHook(event, engine)

    // then
    expect(event.messages.map((message) => messageKeyOf(message))).toEqual([
      "msg_21143774c001uPi36BYiKp6jeh",
      "msg_211437761001Vj9DUJn7sq6dsE",
      "tool:call_1",
      `${event.sessionID}_team_mode_status`,
      "msg_turn2_user",
      "msg_turn2_assistant",
      "tool:call_2",
    ])
  })
})
