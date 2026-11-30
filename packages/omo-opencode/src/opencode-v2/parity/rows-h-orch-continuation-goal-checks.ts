import { expect } from "./bun-test-shim"

import { getSessionAgent } from "../../features/claude-code-session-state"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import type { ToolDefinition } from "@opencode-ai/plugin"
import {
  continuationBoot,
  continuationCompletionOptions,
  fireIdleEdge,
  stopContinuation,
  type ContinuationBoot,
} from "./rows-h-orch-continuation-boot"
import { admissionsOnto, settleTurns, unsafeCast, waitForObservation } from "./rows-h-orch-background-checks"

// The goal and ulw-loop check bodies of the wave-4 H-ORCH rows (plan task
// 32): the /goal command state machine, the three goal tools, the goal idle
// continuation (the ulw-loop engine) and the /ulw-execute template lane run
// over the REAL engine through the prompt interception of task 16 and the
// prompt-async gate. Each row boots the engine once and shares it across its
// check bodies.

const GOAL_OBJECTIVE = "ship the parity row"

const ULW_TEMPLATE = `---
description: parity ulw template
---
<command-instruction>
You are starting an Atlas work session.
<session-context>
user-request: $SESSION_ID
timestamp: $TIMESTAMP
</session-context>
</command-instruction>
<user-request>finish the parity work</user-request>`

const ULW_CONTEXT_MARKER = "<!-- omo-ulw-execute-context -->"

type HookHostContext = {
  readonly session: {
    readonly hook: (name: string, cb: (event: { prompt: { text: string } }) => void) => Promise<unknown>
  }
}

// Observes the prompt hook AFTER the runtime adapter registered, so it reads
// the event object with the adapter's text mutations applied.
async function observePromptTexts(ctx: ContinuationBoot["ctx"]): Promise<string[]> {
  const texts: string[] = []
  const hookCtx = unsafeCast<HookHostContext>(ctx)
  await hookCtx.session.hook("prompt", (event) => {
    texts.push(event.prompt.text)
  })
  return texts
}

function engineToolOf(runtime: ContinuationBoot["runtime"], name: string): ToolDefinition {
  const definition = runtime.engine.tool?.[name]
  if (definition === undefined) throw new Error(`the engine carried no ${name} tool after boot`)
  return definition
}

function toolContext(ctx: ContinuationBoot["ctx"], sessionID: string): Parameters<ToolDefinition["execute"]>[1] {
  return {
    sessionID,
    messageID: "msg_goal_row",
    agent: "sisyphus",
    directory: ctx.location.directory,
    worktree: ctx.location.directory,
    abort: new AbortController().signal,
    metadata: () => {},
    ask: async () => {},
  }
}

// H-ORCH-GOAL: the /goal prompt admission runs the V1 goal state machine
// through the task-16 interception, the three goal tools round-trip through
// the goal.enabled config gate, and an active goal admits exactly one
// internal-tagged continuation per idle edge through the gate.
export async function checkGoalSubsystem(): Promise<void> {
  const completion = continuationCompletionOptions("goal row turn complete")
  const booted = await continuationBoot({ goal: { enabled: true } })
  completion.bind(booted.ctx)
  const { ctx, runtime } = booted
  try {
    // the /goal command through the prompt interception
    await ctx.session.create({ id: "ses_goal_cmd", title: "goal command row" })
    await ctx.session.prompt({ sessionID: "ses_goal_cmd", text: `/goal ${GOAL_OBJECTIVE}` })
    await settleTurns()
    const goalView = await engineToolOf(runtime, "get_goal").execute({ session_id: "ses_goal_cmd" }, toolContext(ctx, "ses_goal_cmd"))
    expect(goalView, "the /goal command stored the objective").toContain(GOAL_OBJECTIVE)

    // the goal tools round-trip
    await ctx.session.create({ id: "ses_goal_tools", title: "goal tools row" })
    const created = await engineToolOf(runtime, "create_goal").execute(
      { objective: GOAL_OBJECTIVE, session_id: "ses_goal_tools" },
      toolContext(ctx, "ses_goal_tools"),
    )
    expect(created, "create_goal records the objective").toContain(GOAL_OBJECTIVE)
    await engineToolOf(runtime, "update_goal").execute({ status: "paused", session_id: "ses_goal_tools" }, toolContext(ctx, "ses_goal_tools"))
    const paused = await engineToolOf(runtime, "get_goal").execute({ session_id: "ses_goal_tools" }, toolContext(ctx, "ses_goal_tools"))
    expect(paused, "update_goal paused the goal").toContain('"status": "paused"')

    // the goal idle continuation: one internal admission per idle edge
    await ctx.session.create({ id: "ses_goal_cont", title: "goal continuation row" })
    await engineToolOf(runtime, "create_goal").execute(
      { objective: GOAL_OBJECTIVE, session_id: "ses_goal_cont" },
      toolContext(ctx, "ses_goal_cont"),
    )
    await fireIdleEdge(booted, "ses_goal_cont")
    await waitForObservation(
      () => (admissionsOnto(ctx, "ses_goal_cont").length > 0 ? true : undefined),
      "goal continuation admission",
    )
    await settleTurns()
    expect(admissionsOnto(ctx, "ses_goal_cont").length, "one idle edge admits one goal continuation").toBe(1)
    const first = unsafeCast<{ metadata?: { omo?: { internal?: boolean } }; text?: string }>(admissionsOnto(ctx, "ses_goal_cont")[0])
    expect(first?.metadata?.omo?.internal, "the goal continuation goes through the gate").toBe(true)
    expect(first?.text ?? "").toContain(GOAL_OBJECTIVE)
    // the gate fingerprints all internal continuation prompts as one intent,
    // so a repeat edge inside the semantic hold coalesces into the standing
    // admission instead of prompting twice
    await new Promise<void>((resolve) => setTimeout(resolve, 2200))
    await fireIdleEdge(booted, "ses_goal_cont")
    await new Promise<void>((resolve) => setTimeout(resolve, 2500))
    await settleTurns()
    expect(
      admissionsOnto(ctx, "ses_goal_cont").length,
      "the repeat edge coalesces into the standing admission, no duplicate prompt",
    ).toBe(1)
  } finally {
    await stopContinuation(booted)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

// H-ORCH-ULW-LOOP: the /ulw-execute command template reaches the chat.message
// lane through the admitted prompt (the context block lands in the rewritten
// prompt text, the session agent is recorded) and the ulw lane session with
// an active goal admits exactly one internal-tagged continuation on the idle
// edge while the boulder owner adds nothing.
export async function checkUlwLoopSubsystem(): Promise<void> {
  const completion = continuationCompletionOptions("ulw loop turn complete")
  const booted = await continuationBoot({ goal: { enabled: true } })
  completion.bind(booted.ctx)
  const { ctx, runtime } = booted
  try {
    await ctx.session.create({ id: "ses_ulw_exec", title: "ulw execute row" })
    const texts = await observePromptTexts(ctx)
    await ctx.session.prompt({ sessionID: "ses_ulw_exec", text: ULW_TEMPLATE })
    await settleTurns()
    expect(
      texts.some((text) => text.includes(ULW_CONTEXT_MARKER)),
      "the ulw context block landed in the admitted prompt",
    ).toBe(true)
    expect(getSessionAgent("ses_ulw_exec"), "the ulw hook set the session agent").toBeDefined()

    await ctx.session.create({ id: "ses_ulw_cont", title: "ulw loop row" })
    await engineToolOf(runtime, "create_goal").execute(
      { objective: GOAL_OBJECTIVE, session_id: "ses_ulw_cont" },
      toolContext(ctx, "ses_ulw_cont"),
    )
    await fireIdleEdge(booted, "ses_ulw_cont")
    await waitForObservation(
      () => (admissionsOnto(ctx, "ses_ulw_cont").length > 0 ? true : undefined),
      "ulw loop continuation admission",
    )
    await settleTurns()
    const admissions = admissionsOnto(ctx, "ses_ulw_cont")
    expect(admissions.length, "the idle edge admits exactly one ulw-loop continuation").toBe(1)
    const only = unsafeCast<{ metadata?: { omo?: { internal?: boolean } }; text?: string }>(admissions[0])
    expect(only?.metadata?.omo?.internal).toBe(true)
    expect(only?.text ?? "").toContain(GOAL_OBJECTIVE)
  } finally {
    await stopContinuation(booted)
    releaseAllPromptAsyncReservationsForTesting()
  }
}
