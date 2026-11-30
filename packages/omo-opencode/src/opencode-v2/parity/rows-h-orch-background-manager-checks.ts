import { expect } from "./bun-test-shim"

import type { PluginInput } from "@opencode-ai/plugin"

import type { SessionMessageInfo } from "@opencode/client"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { unsafeTestValue } from "../../../../../test-support/unsafe-test-value"
import { OhMyOpenCodeConfigSchema } from "../../config"
import { BackgroundManager } from "../../features/background-agent"
import type { PendingParentWake } from "../../features/background-agent/parent-wake-dedupe"
import { ParentWakeSessionInspector } from "../../features/background-agent/parent-wake-session-inspector"
import { createV2ClientShim } from "../client/v2-client-shim"
import { createFakeV2Context, type FakeV2Context } from "./fake-v2-context"
import { childCompletionOptions } from "./rows-h-orch-delegation-checks"
import { BG_PARENT, admissionsOnto, settleTurns, waitForObservation } from "./rows-h-orch-background-checks"

// The manager-level check bodies of the wave-4 H-ORCH background rows (plan
// task 31): the real BackgroundManager and inspector over the shim, without
// the 5s idle gate or the 3s poll interval (L-26 covers those edges live).

function pluginContextOf(client: unknown, directory: string): PluginInput {
  return {
    project: { id: "prj_bg_rows", worktree: directory, time: { created: 0 } },
    directory,
    worktree: directory,
    serverUrl: new URL("http://localhost:4096"),
    experimental_workspace: { register: () => {} },
    $: {} as PluginInput["$"],
    client: client as PluginInput["client"],
  }
}

function backgroundManagerOf(ctx: FakeV2Context): BackgroundManager {
  const config = OhMyOpenCodeConfigSchema.parse({
    background_task: { syncPollTimeoutMs: 60000, taskCleanupDelayMs: 60000 },
  })
  return new BackgroundManager({
    pluginContext: pluginContextOf(createV2ClientShim(ctx, { promptWaitPollMs: 1 }), ctx.location.directory),
    config: config.background_task,
  })
}

async function launchOntoManager(manager: BackgroundManager, ctx: FakeV2Context, description: string): Promise<string> {
  const task = await manager.launch({
    description,
    prompt: "answer with the parity phrase",
    agent: "explore",
    parentSessionId: BG_PARENT,
    parentMessageId: "msg_bg_parent_turn",
  })
  await waitForObservation(() => {
    const childID = [...ctx.__sessions.keys()].find((id) => id !== BG_PARENT)
    return childID === undefined ? undefined : true
  }, "background child session")
  return task.id
}

async function checkBackgroundWakeDedupe(): Promise<void> {
  // given: a child whose admission completes it inside the fake store
  const completion = childCompletionOptions("background parity answer")
  const ctx = createFakeV2Context(completion.options)
  completion.bind(ctx)
  await ctx.session.create({ id: BG_PARENT, title: "background parent" })
  const manager = backgroundManagerOf(ctx)
  try {
    const taskId = await launchOntoManager(manager, ctx, "wake dedupe probe")
    await waitForObservation(() => (manager.getTask(taskId)?.status === "running" ? true : undefined), "task running")

    // when: the idle event arrives twice (the deferral dedupe collapses the
    // second) and then the completion poll runs (the production completion
    // detector on 2.4.1): two triggers, one wake
    const childID = [...ctx.__sessions.keys()].find((id) => id !== BG_PARENT) as string
    manager.handleEvent({ type: "session.idle", properties: { sessionID: childID } })
    manager.handleEvent({ type: "session.idle", properties: { sessionID: childID } })
    await unsafeTestValue<() => Promise<void>>(manager["pollRunningTasks"].bind(manager))()
    expect(manager.getTask(taskId)?.status).toBe("completed")

    // then: exactly one admitted parent prompt through the gate
    await waitForObservation(
      () => (admissionsOnto(ctx, BG_PARENT).length > 0 ? true : undefined),
      "parent wake admission",
    )
    await settleTurns()
    expect(admissionsOnto(ctx, BG_PARENT).length, "two wake triggers admit exactly one parent prompt").toBe(1)
    const wake = admissionsOnto(ctx, BG_PARENT)[0] as
      { metadata?: { omo?: { internal?: boolean } }; text?: string } | undefined
    expect(wake?.metadata?.omo?.internal).toBe(true)
    expect(wake?.text).toContain("wake dedupe probe")
    expect(wake?.text).toContain("BACKGROUND TASK COMPLETED")
  } finally {
    await manager.shutdown()
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function checkBackgroundAbortCancels(): Promise<void> {
  // given: a busy child nobody completes
  const ctx = createFakeV2Context()
  await ctx.session.create({ id: BG_PARENT, title: "background parent" })
  const manager = backgroundManagerOf(ctx)
  try {
    const taskId = await launchOntoManager(manager, ctx, "abort probe")
    await waitForObservation(() => (manager.getTask(taskId)?.status === "running" ? true : undefined), "task running")
    const childID = [...ctx.__sessions.keys()].find((id) => id !== BG_PARENT) as string
    // when
    const cancelled = await manager.cancelTask(taskId, { source: "parity-row", abortSession: true })

    // then
    expect(cancelled, "the cancel succeeds").toBe(true)
    expect(manager.getTask(taskId)?.status).toBe("cancelled")
    const interrupts = ctx.__calls.filter((call) => call.op === "session.interrupt")
    expect(
      interrupts.some((call) => (call.args[0] as { sessionID?: string })?.sessionID === childID),
      "the cancel aborts the child through the shim abort",
    ).toBe(true)
  } finally {
    await manager.shutdown()
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function checkInspectorSeesToolState(): Promise<void> {
  // given: a parent whose latest assistant tool part is running
  const ctx = createFakeV2Context()
  await ctx.session.create({ id: BG_PARENT, title: "inspected parent" })
  seedAssistantToolEntry(ctx, BG_PARENT, "msg_bg_tool_running", "streaming", 5)
  const shim = createV2ClientShim(ctx, { promptWaitPollMs: 1 })
  const inspector = new ParentWakeSessionInspector(unsafeTestValue(shim), {
    directory: ctx.location.directory,
    acceptedMessageSkewMs: 1000,
    toolCallDeferMaxMs: 5000,
    userMessageInProgressWindowMs: 0,
  })
  const wake: PendingParentWake = { promptContext: {}, notifications: ["note"], shouldReply: true, dispatchedAt: 1 }

  // when: the wake safety decision runs against the running tool state
  const running = await inspector.shouldDeferForHistory(BG_PARENT, wake)

  // then
  expect(running.defer, "a running tool block defers the wake").toBe(true)

  // when: the same call site completes and the row stamps move
  seedAssistantToolEntry(ctx, BG_PARENT, "msg_bg_tool_done", "completed", 6)
  const row = ctx.__sessions.get(BG_PARENT)
  if (row === undefined) throw new Error(`unknown session ${BG_PARENT}`)
  // A same-millisecond update leaves the stamps identical and the stamp-aware
  // snapshot cache stale; move the stamp the way the host does on writes.
  row.info.time.updated = (row.info.time.updated ?? 0) + 1
  const settled = await inspector.shouldDeferForHistory(BG_PARENT, { ...wake })

  // then: the codec-fed inspector reads the LATEST tool state, not the cached one
  expect(settled.defer, "a completed tool block no longer defers the wake").toBe(false)
  expect(
    await inspector.hasAssistantOrToolOutputAfterDispatchedWake(BG_PARENT, { ...wake, dispatchedAt: 1 }),
    "the completed tool output counts as parent-visible output",
  ).toBe(true)
}

export { checkBackgroundWakeDedupe, checkBackgroundAbortCancels, checkInspectorSeesToolState }

// The inspector seeding helper: an assistant entry whose tool part carries the requested state.
type InspectorToolStatus = "streaming" | "completed"
type AssistantEntry = Extract<SessionMessageInfo, { type: "assistant" }>
type ToolContent = Extract<AssistantEntry["content"][number], { type: "tool" }>

export function seedAssistantToolEntry(
  ctx: FakeV2Context,
  sessionID: string,
  messageID: string,
  status: InspectorToolStatus,
  created: number,
): void {
  const record = ctx.__sessions.get(sessionID)
  if (record === undefined) throw new Error(`unknown session ${sessionID}`)
  const state: ToolContent["state"] =
    status === "streaming"
      ? { status: "streaming", input: "{}" }
      : { status: "completed", input: {}, content: [{ type: "text", text: "matches found" }], metadata: {} }
  const toolPart: ToolContent = {
    type: "tool",
    id: `call_${created}`,
    name: "grep",
    state,
    time: status === "completed" ? { created, completed: created + 1 } : { created },
  }
  const entry: AssistantEntry = {
    id: messageID,
    type: "assistant",
    agent: "build",
    model: { id: "claude-x", providerID: "anthropic" },
    content: [toolPart],
    ...(status === "completed" ? { finish: "stop" as const } : {}),
    time: status === "completed" ? { created, completed: created + 1 } : { created },
  }
  ;(record.context as SessionMessageInfo[]).push(entry)
}
