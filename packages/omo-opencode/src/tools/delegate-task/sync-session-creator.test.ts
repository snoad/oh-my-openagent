import { describe, expect, test } from "bun:test"

import { createSyncSession } from "./sync-session-creator"
import { TEAM_TOOL_DENYLIST } from "../../shared/agent-tool-restrictions"

const TEAM_ON_SESSION_PERMISSION = [
  { permission: "question", action: "deny", pattern: "*" },
  ...Object.keys(TEAM_TOOL_DENYLIST).map((permission) => ({ permission, action: "deny", pattern: "*" })),
]

describe("createSyncSession", () => {
  test("creates child session with question permission denied", async () => {
    // given
    const createCalls: Array<Record<string, unknown>> = []
    const client = {
      session: {
        get: async () => ({ data: { directory: "/parent" } }),
        create: async (input: Record<string, unknown>) => {
          createCalls.push(input)
          return { data: { id: "ses_child" } }
        },
      },
    }

    // when
    const result = await createSyncSession(client as never, {
      parentSessionID: "ses_parent",
      agentToUse: "explore",
      description: "test task",
      defaultDirectory: "/fallback",
      includeTeamToolDenylist: false,
    })

    // then
    expect(result).toEqual({ ok: true, sessionID: "ses_child", parentDirectory: "/parent" })
    expect(createCalls).toHaveLength(1)
    expect(createCalls[0]?.body).toEqual({
      parentID: "ses_parent",
      title: "test task (@explore subagent)",
      permission: [{ permission: "question", action: "deny", pattern: "*" }],
    })
  })

  test("carries the team tool denylist in the create body when team mode is on", async () => {
    // given
    const createCalls: Array<Record<string, unknown>> = []
    const client = {
      session: {
        get: async () => ({ data: { directory: "/parent" } }),
        create: async (input: Record<string, unknown>) => {
          createCalls.push(input)
          return { data: { id: "ses_child" } }
        },
      },
    }

    // when
    await createSyncSession(client as never, {
      parentSessionID: "ses_parent",
      agentToUse: "explore",
      description: "test task",
      defaultDirectory: "/fallback",
      includeTeamToolDenylist: true,
    })

    // then - question deny first, then the 12 team tool denies in denylist order
    expect(createCalls).toHaveLength(1)
    expect(createCalls[0]?.body).toEqual({
      parentID: "ses_parent",
      title: "test task (@explore subagent)",
      permission: TEAM_ON_SESSION_PERMISSION,
    })
  })

  test("prefixes the category in the child session title", async () => {
    // given
    const createCalls: Array<Record<string, unknown>> = []
    const client = {
      session: {
        get: async () => ({ data: { directory: "/parent" } }),
        create: async (input: Record<string, unknown>) => {
          createCalls.push(input)
          return { data: { id: "ses_child" } }
        },
      },
    }
    const input = {
      parentSessionID: "ses_parent",
      agentToUse: "explore",
      description: "test task",
      defaultDirectory: "/fallback",
      category: "quick",
      includeTeamToolDenylist: false,
    }

    // when
    await createSyncSession(client as never, input)

    // then
    const body = createCalls[0]?.body as Record<string, unknown> | undefined
    expect(body?.title).toBe("[quick] test task (@explore subagent)")
  })
})
