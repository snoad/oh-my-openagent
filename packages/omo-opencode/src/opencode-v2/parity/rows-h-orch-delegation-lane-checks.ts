import { expect } from "./bun-test-shim"

import type { MetadataCall } from "./rows-h-orch-delegation-checks"
import {
  callOps,
  childCompletionOptions,
  childSessionIDOf,
  createDelegationParent,
  DELEGATION_ANSWER,
  DELEGATION_PARENT,
  delegationBoot,
  stopDelegation,
  toolContextOf,
  withIsolatedDelegationEnvironment,
} from "./rows-h-orch-delegation-checks"

// The sync-lane and category-lane check bodies of the wave-4 H-ORCH
// delegation rows (plan task 30): each drives the real engine task tool
// execute against the fixture-backed fake ctx inside the shared harness of
// rows-h-orch-delegation-checks.ts.

async function checkSyncChild(): Promise<void> {
  // given
  const completion = childCompletionOptions(DELEGATION_ANSWER)
  const booted = await delegationBoot(completion.options)
  completion.bind(booted.ctx)
  const ctx = booted.ctx
  const metadataCalls: MetadataCall[] = []
  const controller = new AbortController()
  await createDelegationParent(ctx)
  try {
    // when
    const result = (await booted.taskTool.execute(
      {
        subagent_type: "explore",
        description: "probe task",
        prompt: "answer with the parity phrase",
        run_in_background: false,
      },
      toolContextOf(ctx, controller.signal, metadataCalls),
    )) as string

    // then
    const childID = childSessionIDOf(ctx)
    const child = ctx.__sessions.get(childID)?.info
    expect(child?.parentID).toBe(DELEGATION_PARENT)
    expect(child?.title).toContain("(@explore subagent)")
    expect(child?.metadata?.["omo.delegate"]).toEqual({ parentID: DELEGATION_PARENT, questionDenied: true })
    const admission = ctx.__calls.find((call) => call.op === "session.prompt")?.args[0] as
      | { sessionID?: string; agents?: ReadonlyArray<{ name: string }>; metadata?: { omo?: { internal?: boolean } } }
      | undefined
    expect(admission?.sessionID).toBe(childID)
    expect(admission?.agents).toEqual([{ name: "explore" }])
    expect(admission?.metadata?.omo?.internal).toBe(true)
    expect(result).toContain("Task completed in")
    expect(result).toContain(DELEGATION_ANSWER)
    expect(result).toContain(`<task_metadata>\nsession_id: ${childID}`)
    expect(result).toContain("subagent: explore")
    expect(metadataCalls.some((call) => call.title === "probe task")).toBe(true)
    expect(callOps(ctx, "session.prompt")).toBe(1)
    expect(callOps(ctx, "session.interrupt")).toBe(1)
  } finally {
    await stopDelegation(booted)
  }
}

async function checkSyncAbort(): Promise<void> {
  // given: no completion observer, so the child stays busy and the abort
  // path is the only way the delegation can end
  const booted = await delegationBoot()
  const ctx = booted.ctx
  const interrupts: boolean[] = []
  const originalInterrupt = ctx.session.interrupt.bind(ctx.session)
  ctx.session.interrupt = async (input) => {
    const response = await originalInterrupt(input)
    interrupts.push(response.interrupted)
    return response
  }
  const metadataCalls: MetadataCall[] = []
  const controller = new AbortController()
  await createDelegationParent(ctx)
  try {
    // when
    const pending = booted.taskTool.execute(
      {
        subagent_type: "explore",
        description: "abort probe",
        prompt: "never finishes",
        run_in_background: false,
      },
      toolContextOf(ctx, controller.signal, metadataCalls),
    ) as Promise<string>
    controller.abort()
    const result = await pending

    // then: the poller abort interrupts the busy child; the handed-back
    // abort sees the now idle child, so exactly one effective interrupt
    const childID = childSessionIDOf(ctx)
    expect(result).toContain("Task aborted.")
    expect(result).toContain(`Session ID: ${childID}`)
    expect(interrupts).toEqual([true, false])
    expect(ctx.__sessions.get(childID)?.busy).toBe(false)
  } finally {
    await stopDelegation(booted)
  }
}

async function checkUnknownCategory(): Promise<void> {
  // given
  const booted = await delegationBoot()
  const ctx = booted.ctx
  const metadataCalls: MetadataCall[] = []
  const controller = new AbortController()
  await createDelegationParent(ctx)
  try {
    // when
    const result = (await booted.taskTool.execute(
      {
        category: "no-such-lane",
        description: "unknown lane",
        prompt: "never spawns",
        run_in_background: false,
      },
      toolContextOf(ctx, controller.signal, metadataCalls),
    )) as string

    // then
    expect(result).toContain('Unknown category: "no-such-lane". Available: ')
    expect(result).toContain("quick")
    expect(callOps(ctx, "session.prompt")).toBe(0)
    expect(callOps(ctx, "session.interrupt")).toBe(0)
    expect(ctx.__sessions.size).toBe(1)
  } finally {
    await stopDelegation(booted)
  }
}

export async function checkDelegationSyncChild(): Promise<void> {
  await withIsolatedDelegationEnvironment(checkSyncChild)
}

export async function checkDelegationSyncAbort(): Promise<void> {
  await withIsolatedDelegationEnvironment(checkSyncAbort)
}

export async function checkDelegationUnknownCategory(): Promise<void> {
  await withIsolatedDelegationEnvironment(checkUnknownCategory)
}
