import { expect } from "./bun-test-shim"

import type { Hooks } from "@opencode-ai/plugin"

import {
  registerCompactionHookAdapters,
  resetCompactionAdaptationStateForTesting,
} from "../hooks/adapt-compaction-hooks"
import type { V2Runtime } from "../runtime/stop-v2-runtime"
import { createFakeV2Context } from "./fake-v2-context"
import { PENDING_TODOS } from "./rows-h-orch-continuation-checks"
import { seedSessionTodos } from "./rows-h-orch-continuation-boot"
import { settleTurns, waitForObservation } from "./rows-h-orch-background-checks"

// The compaction-preservation and reload-drain check bodies of the wave-4
// H-ORCH rows (plan task 32): the todo snapshot capture/restore runs through
// the compaction adapters registered standalone over the fake ctx (the same
// harness as the H-HOOK compaction rows); the row ledger lives in
// rows-h-orch-continuation.ts.

const COMPACT_SESSION = "ses_comp_restore"
const COMPACT_KEEP_SESSION = "ses_comp_keep"

function compactionRuntimeOf(engine: Hooks): V2Runtime {
  return {
    directory: "ctx.location.directory",
    engine,
    tracker: { releasedDeps: new Set(), sharedHandles: [] },
    abort: new AbortController(),
    subscriptions: [],
    stop: async () => {},
    stopped: false,
  }
}

// The raw-subscriber queue consumes one macrotask per hop; four rounds
// cover dispatch, queue drain, the engine handler and the snapshot read.
async function flushRaw(): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}

async function pushCompactionEvent(
  ctx: ReturnType<typeof createFakeV2Context>,
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  ctx.__pushEvent({ type, created: 1, data })
  await flushRaw()
}

async function stopCompactionRuntime(runtime: V2Runtime): Promise<void> {
  runtime.abort.abort()
  for (const subscription of runtime.subscriptions ?? []) await subscription.stop()
}

function metadataTodosOf(ctx: ReturnType<typeof createFakeV2Context>, sessionID: string): unknown {
  return ctx.__sessions.get(sessionID)?.info.metadata?.["omo.todos"]
}

// H-ORCH-COMPACT-TODO-RESTORE: the compaction lifecycle keeps the todos: the
// started event captures the plugin store snapshot and the ended event
// restores it through updateSessionMetadata when the host store lost them.
export async function checkCompactionTodosRestoreOnLoss(): Promise<void> {
  resetCompactionAdaptationStateForTesting()
  const ctx = createFakeV2Context()
  const runtime = compactionRuntimeOf({})
  await registerCompactionHookAdapters({ ctx, runtime })
  try {
    await ctx.session.create({ id: COMPACT_SESSION, title: "compaction restore row" })
    await seedSessionTodos(ctx, COMPACT_SESSION, PENDING_TODOS)

    await pushCompactionEvent(ctx, "session.compaction.started", { sessionID: COMPACT_SESSION })
    await ctx.session.update({ sessionID: COMPACT_SESSION, metadata: { "omo.todos": [] } })
    const record = ctx.__sessions.get(COMPACT_SESSION)
    if (record === undefined) throw new Error(`unknown session ${COMPACT_SESSION}`)
    record.info.time.updated = (record.info.time.updated ?? 0) + 1

    await pushCompactionEvent(ctx, "session.compaction.ended", {
      sessionID: COMPACT_SESSION,
      summary: "the finished summary",
    })
    await waitForObservation(
      () => {
        const todos = metadataTodosOf(ctx, COMPACT_SESSION)
        return Array.isArray(todos) && todos.length === PENDING_TODOS.length ? true : undefined
      },
      "restored todo snapshot",
    )
    const restored = metadataTodosOf(ctx, COMPACT_SESSION) as Array<{ content?: string; status?: string }>
    expect(restored.map((todo) => todo.content)).toContain("keep the boulder rolling")
    expect(restored.map((todo) => todo.status)).toContain("pending")
  } finally {
    await stopCompactionRuntime(runtime)
    resetCompactionAdaptationStateForTesting()
  }
}

// H-ORCH-COMPACT-TODO-NOOVER: a detailed todo list present after compaction
// is never overwritten by the restore (the V1 preserver semantics).
export async function checkCompactionTodosNoOverwrite(): Promise<void> {
  resetCompactionAdaptationStateForTesting()
  const ctx = createFakeV2Context()
  const runtime = compactionRuntimeOf({})
  await registerCompactionHookAdapters({ ctx, runtime })
  try {
    await ctx.session.create({ id: COMPACT_KEEP_SESSION, title: "compaction keep row" })
    await seedSessionTodos(ctx, COMPACT_KEEP_SESSION, PENDING_TODOS)

    await pushCompactionEvent(ctx, "session.compaction.started", { sessionID: COMPACT_KEEP_SESSION })
    await seedSessionTodos(ctx, COMPACT_KEEP_SESSION, [{ content: "fresh post compaction work", status: "in_progress" }])

    await pushCompactionEvent(ctx, "session.compaction.ended", {
      sessionID: COMPACT_KEEP_SESSION,
      summary: "the finished summary",
    })
    await settleTurns()
    const todos = metadataTodosOf(ctx, COMPACT_KEEP_SESSION) as Array<{ content?: string }>
    expect(todos).toHaveLength(1)
    expect(todos[0]?.content).toBe("fresh post compaction work")
  } finally {
    await stopCompactionRuntime(runtime)
    resetCompactionAdaptationStateForTesting()
  }
}
