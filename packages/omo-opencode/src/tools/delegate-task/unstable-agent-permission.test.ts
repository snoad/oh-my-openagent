import { describe, expect, test } from "bun:test"

import { executeUnstableAgentTask } from "./unstable-agent-task"
import { TEAM_TOOL_DENYLIST } from "../../shared/agent-tool-restrictions"
import { unsafeTestValue } from "../../../../../test-support/unsafe-test-value"

const TEAM_ON_SESSION_PERMISSION = [
  { permission: "question", action: "deny", pattern: "*" },
  ...Object.keys(TEAM_TOOL_DENYLIST).map((permission) => ({ permission, action: "deny", pattern: "*" })),
]

describe("executeUnstableAgentTask session permission", () => {
  test("passes question-deny session permission into background launch", async () => {
    // given
    const launchCalls: Array<Record<string, unknown>> = []
    const mockManager = {
      launch: async (input: Record<string, unknown>) => {
        launchCalls.push(input)
        return {
          id: "bg_unstable_permission",
          sessionId: "ses_unstable_permission",
          description: "test task",
          agent: "sisyphus-junior",
          status: "running",
        }
      },
      getTask: () => ({
        id: "bg_unstable_permission",
        sessionId: "ses_unstable_permission",
        status: "interrupt",
        description: "test task",
        agent: "sisyphus-junior",
        error: "stop after launch",
      }),
    }
    const toolContext = {
      sessionID: "parent-session",
      messageID: "msg_parent",
      agent: "sisyphus",
      metadata: () => {},
      abort: new AbortController().signal,
    } satisfies Parameters<typeof executeUnstableAgentTask>[1]
    const executorContext = unsafeTestValue<Parameters<typeof executeUnstableAgentTask>[2]>({
      manager: mockManager,
      client: {
        session: {
          status: async () => ({ data: {} }),
          messages: async () => ({ data: [] }),
        },
      },
    })
    const parentContext = {
      sessionID: "parent-session",
      messageID: "msg_parent",
    } satisfies Parameters<typeof executeUnstableAgentTask>[3]

    // when
    await executeUnstableAgentTask(
      {
        prompt: "test prompt",
        description: "test task",
        category: "test",
        load_skills: [],
        run_in_background: false,
      },
      toolContext,
      executorContext,
      parentContext,
      "sisyphus-junior",
      undefined,
      undefined,
      "test-model",
    )

    // then
    expect(launchCalls).toHaveLength(1)
    expect(launchCalls[0]?.sessionPermission).toEqual([{ permission: "question", action: "deny", pattern: "*" }])
  })

  test("carries the team tool denylist into the launch when team mode is on", async () => {
    // given
    const launchCalls: Array<Record<string, unknown>> = []
    const mockManager = {
      launch: async (input: Record<string, unknown>) => {
        launchCalls.push(input)
        return {
          id: "bg_unstable_permission_team",
          sessionId: "ses_unstable_permission_team",
          description: "test task",
          agent: "sisyphus-junior",
          status: "running",
        }
      },
      getTask: () => ({
        id: "bg_unstable_permission_team",
        sessionId: "ses_unstable_permission_team",
        status: "interrupt",
        description: "test task",
        agent: "sisyphus-junior",
        error: "stop after launch",
      }),
    }
    const toolContext = {
      sessionID: "parent-session",
      messageID: "msg_parent",
      agent: "sisyphus",
      metadata: () => {},
      abort: new AbortController().signal,
    } satisfies Parameters<typeof executeUnstableAgentTask>[1]
    const executorContext = unsafeTestValue<Parameters<typeof executeUnstableAgentTask>[2]>({
      manager: mockManager,
      client: {
        session: {
          status: async () => ({ data: {} }),
          messages: async () => ({ data: [] }),
        },
      },
      teamModeEnabled: true,
    })
    const parentContext = {
      sessionID: "parent-session",
      messageID: "msg_parent",
    } satisfies Parameters<typeof executeUnstableAgentTask>[3]

    // when
    await executeUnstableAgentTask(
      {
        prompt: "test prompt",
        description: "test task",
        category: "test",
        load_skills: [],
        run_in_background: false,
      },
      toolContext,
      executorContext,
      parentContext,
      "sisyphus-junior",
      undefined,
      undefined,
      "test-model",
    )

    // then - question deny first, then the 12 team tool denies in denylist order
    expect(launchCalls).toHaveLength(1)
    expect(launchCalls[0]?.sessionPermission).toEqual(TEAM_ON_SESSION_PERMISSION)
  })
})
