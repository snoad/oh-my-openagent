import { expect } from "./bun-test-shim"

import type { ToolDefinition } from "@opencode-ai/plugin"

import type { SessionMessageInfo } from "@opencode/client"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { abortWithTimeout } from "../../features/background-agent/abort-with-timeout"
import { createV2ClientShim } from "../client/v2-client-shim"
import {
  childSessionIDOf,
  childCompletionOptions,
  createDelegationParent,
  DELEGATION_PARENT,
  delegationBoot,
  MetadataCall,
  stopDelegation,
  toolContextOf,
  type DelegationBoot,
} from "./rows-h-orch-delegation-checks"
import { createFakeV2Context, type FakeV2Context, type FakeV2ContextOptions } from "./fake-v2-context"

// The real-engine check bodies of the wave-4 H-ORCH background rows (plan
// task 31): the background spawn and the background tools run through the
// real engine tools over the client shim; rows-h-orch-background.ts holds
// the row ledger and the manager-level rows live in the sibling checks file.

export const BG_ANSWER = "background parity answer"
export const BG_PARENT = "ses_bg_parent"

const LAUNCH_TASK_ID = /Background Task ID: (bg_[a-z0-9]+)/

// The row files are non-test sources, so the root test-support cast helper
// cannot be imported here (the declaration build's rootDir); this is the
// same one-line cast that helper performs.
export function unsafeCast<T>(value: unknown): T {
  return value as T
}

export function engineToolOf(runtime: DelegationBoot["runtime"], name: string): ToolDefinition {
  const definition = runtime.engine.tool?.[name]
  if (definition === undefined) throw new Error(`the engine carried no ${name} tool after boot`)
  return definition
}

// Bounded observation without a fixed sleep: the probe re-reads live state
// every scheduler tick until it observes the condition or the bound.
export async function waitForObservation<T>(probe: () => T | undefined, label: string, boundMs = 4000): Promise<T> {
  const deadline = Date.now() + boundMs
  for (;;) {
    const observed = probe()
    if (observed !== undefined && observed !== false) return observed
    if (Date.now() >= deadline) throw new Error(`the ${label} never appeared within ${String(boundMs)}ms`)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

export async function settleTurns(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 10))
}

export function admissionsOnto(ctx: FakeV2Context, sessionID: string): Array<Record<string, unknown>> {
  return ctx.__calls
    .filter((call) => call.op === "session.prompt")
    .map((call) => call.args[0] as Record<string, unknown>)
    .filter((admission) => admission["sessionID"] === sessionID)
}

async function launchBackgroundTask(
  booted: DelegationBoot,
  description: string,
  metadataCalls: MetadataCall[],
): Promise<{ readonly launch: string; readonly taskId: string }> {
  const controller = new AbortController()
  const launch = (await booted.taskTool.execute(
    { subagent_type: "explore", description, prompt: "answer with the parity phrase", run_in_background: true },
    toolContextOf(booted.ctx, controller.signal, metadataCalls),
  )) as string
  const taskId = LAUNCH_TASK_ID.exec(launch)?.[1]
  expect(taskId, `the launch answer names the background task: ${launch}`).toBeDefined()
  return { launch, taskId: taskId as string }
}

export async function checkBackgroundSpawn(): Promise<void> {
  // given
  const completion = childCompletionOptions(BG_ANSWER)
  const booted = await delegationBoot(completion.options)
  completion.bind(booted.ctx)
  const ctx = booted.ctx
  const metadataCalls: MetadataCall[] = []
  await createDelegationParent(ctx)
  try {
    // when
    const { launch, taskId } = await launchBackgroundTask(booted, "background spawn probe", metadataCalls)
    const childID = await waitForObservation(() => {
      const id = childSessionIDOf(ctx)
      return id === undefined ? undefined : id
    }, "background child session")

    // then
    expect(ctx.__sessions.get(childID)?.info.parentID).toBe(DELEGATION_PARENT)
    const admission = admissionsOnto(ctx, childID)[0] as
      { agents?: ReadonlyArray<{ name: string }>; metadata?: { omo?: { internal?: boolean } } } | undefined
    expect(admission?.agents).toEqual([{ name: "explore" }])
    expect(admission?.metadata?.omo?.internal).toBe(true)
    expect(admissionsOnto(ctx, DELEGATION_PARENT), "the launch never prompts the parent").toHaveLength(0)
    expect(launch).toContain("Background task launched")
    expect(metadataCalls.some((call) => call.title === "background spawn probe")).toBe(true)
    const outputTool = engineToolOf(booted.runtime, "background_output")
    const output = (await outputTool.execute(
      { task_id: taskId },
      toolContextOf(ctx, new AbortController().signal, metadataCalls),
    )) as string
    expect(output).toContain("Task Status")
    expect(output).toContain(taskId)
    expect(output).toContain("background spawn probe")
    expect(output).toContain("Session ID")
  } finally {
    await stopDelegation(booted)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

export async function checkBackgroundTools(): Promise<void> {
  // given
  const completion = childCompletionOptions(BG_ANSWER)
  const booted = await delegationBoot(completion.options)
  completion.bind(booted.ctx)
  const ctx = booted.ctx
  const metadataCalls: MetadataCall[] = []
  await createDelegationParent(ctx)
  try {
    // when: one completing task drives background_output, one busy task drives background_cancel
    const { taskId } = await launchBackgroundTask(booted, "tools probe", metadataCalls)
    const busy = await launchBackgroundTask(booted, "tools cancel probe", metadataCalls)
    const busyChildID = await waitForObservation(() => {
      const children = [...ctx.__sessions.keys()].filter((id) => id.startsWith("ses_") && id !== DELEGATION_PARENT)
      return children.length >= 2 ? children[1] : undefined
    }, "second background child session")

    // then: background_output answers the registered task view through the shim
    const outputTool = engineToolOf(booted.runtime, "background_output")
    const output = (await outputTool.execute(
      { task_id: taskId },
      toolContextOf(ctx, new AbortController().signal, metadataCalls),
    )) as string
    expect(output).toContain("Task Status")
    expect(output).toContain(taskId)
    expect(output).toContain("tools probe")

    const cancelTool = engineToolOf(booted.runtime, "background_cancel")
    const cancelled = (await cancelTool.execute(
      { taskId: busy.taskId },
      toolContextOf(ctx, new AbortController().signal, metadataCalls),
    )) as string
    expect(cancelled).toContain("Task cancelled successfully")
    expect(cancelled).toContain(busy.taskId)
    const interrupts = ctx.__calls.filter((call) => call.op === "session.interrupt")
    expect(
      interrupts.some((call) => (call.args[0] as { sessionID?: string })?.sessionID === busyChildID),
      "the cancel aborts the busy child session",
    ).toBe(true)
  } finally {
    await stopDelegation(booted)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

// The abort-with-timeout bound is the completion teardown's abort race: a
// host whose interrupt never answers must resolve false at the bound instead
// of hanging the cancellation.
export async function checkAbortWithTimeoutBound(): Promise<void> {
  const ctx = createFakeV2Context()
  const shim = createV2ClientShim(ctx, { promptWaitPollMs: 1 })
  await ctx.session.create({ id: BG_PARENT })
  const originalInterrupt = ctx.session.interrupt.bind(ctx.session)
  let interruptCalls = 0
  ctx.session.interrupt = (input) => {
    interruptCalls += 1
    void originalInterrupt(input)
    return new Promise<never>(() => {})
  }
  const startedAt = Date.now()
  const outcome = await abortWithTimeout(unsafeCast(shim), BG_PARENT, 25)
  expect(outcome, "the hanging abort resolves false at the bound").toBe(false)
  expect(interruptCalls).toBe(1)
  expect(Date.now() - startedAt, "the abort race resolves at the timeout bound, not the overall wait").toBeLessThan(
    2000,
  )
}
