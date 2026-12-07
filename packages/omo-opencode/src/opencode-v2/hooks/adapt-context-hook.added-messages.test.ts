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
