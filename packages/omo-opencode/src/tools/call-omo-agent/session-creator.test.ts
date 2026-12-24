import { describe, expect, test } from "bun:test"

import { createOrGetSession } from "./session-creator"
import { TEAM_TOOL_DENYLIST } from "../../shared/agent-tool-restrictions"
import { _resetForTesting, subagentSessions } from "../../features/claude-code-session-state"
import { unsafeTestValue } from "../../../../../test-support/unsafe-test-value"

const TEAM_ON_SESSION_PERMISSION = [
  { permission: "question", action: "deny", pattern: "*" },
  ...Object.keys(TEAM_TOOL_DENYLIST).map((permission) => ({ permission, action: "deny", pattern: "*" })),
]

describe("call-omo-agent createOrGetSession", () => {
  test("creates child session with question-deny permission and tracks it as subagent session", async () => {
    // given
    _resetForTesting()

    const createCalls: Array<unknown> = []
    const ctx = {
      directory: "/project",
      client: {
        session: {
          get: async () => ({ data: { directory: "/parent" } }),
          create: async (args: unknown) => {
            createCalls.push(args)
            return { data: { id: "ses_child" } }
          },
        },
      },
    }

    const toolContext = {
      sessionID: "ses_parent",
      messageID: "msg_parent",
      agent: "sisyphus",
      abort: new AbortController().signal,
    }

    const args = {
      description: "test",
      prompt: "hello",
      subagent_type: "explore",
      run_in_background: true,
    }

    // when
    const result = await createOrGetSession(
      unsafeTestValue(args),
      unsafeTestValue(toolContext),
      unsafeTestValue(ctx),
      undefined,
      false,
    )

    // then
    expect(result).toEqual({ sessionID: "ses_child", isNew: true })
    expect(createCalls).toHaveLength(1)
    const createBody = unsafeTestValue(createCalls[0])?.body
    expect(createBody?.parentID).toBe("ses_parent")
    expect(createBody?.permission).toEqual([{ permission: "question", action: "deny", pattern: "*" }])
    expect(subagentSessions.has("ses_child")).toBe(true)
  })

  test("carries the team tool denylist in the create body when team mode is on", async () => {
    // given
    _resetForTesting()

    const createCalls: Array<unknown> = []
    const ctx = {
      directory: "/project",
      client: {
        session: {
          get: async () => ({ data: { directory: "/parent" } }),
          create: async (args: unknown) => {
            createCalls.push(args)
            return { data: { id: "ses_child_team" } }
          },
        },
      },
    }

    const toolContext = {
      sessionID: "ses_parent",
      messageID: "msg_parent",
      agent: "sisyphus",
      abort: new AbortController().signal,
    }

    const args = {
      description: "test",
      prompt: "hello",
      subagent_type: "explore",
      run_in_background: false,
    }

    // when
    const result = await createOrGetSession(
      unsafeTestValue(args),
      unsafeTestValue(toolContext),
      unsafeTestValue(ctx),
      undefined,
      true,
    )

    // then - question deny first, then the 12 team tool denies in denylist order
    expect(result).toEqual({ sessionID: "ses_child_team", isNew: true })
    expect(createCalls).toHaveLength(1)
    const createBody = unsafeTestValue(createCalls[0])?.body
    expect(createBody?.permission).toEqual(TEAM_ON_SESSION_PERMISSION)
  })
})
