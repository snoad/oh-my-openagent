import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { SessionMessageInfo } from "@opencode/client"

import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import type { OmoConfigEnv } from "@oh-my-opencode/omo-config-core"
import { OhMyOpenCodeConfigSchema } from "../../config"
import type { PluginConfigValidation } from "../../config/validate"
import { startV2Runtime } from "../runtime/start-v2-runtime"
import type { V2Runtime } from "../runtime/stop-v2-runtime"
import { resetV2ProcessStateForTesting } from "../runtime/v2-runtime-deps"
import { createFakeV2Context, type FakeV2Context, type FakeV2ContextOptions } from "./fake-v2-context"
import { createFakeV2SideEffects } from "./fake-v2-side-effects"

// The shared boot of the wave-4 H-ORCH continuation rows (plan task 32): the
// real engine over the fake ctx with side-effect-free deps, the environment
// isolated to a temp home so the machine's real goal/ulw state cannot leak
// in, and an optional config override (the goal rows need goal.enabled).

export type ContinuationBoot = {
  readonly ctx: FakeV2Context
  readonly runtime: V2Runtime
}

function continuationConfigChain(overrides: Record<string, unknown>) {
  return (_directory: string, _environment?: OmoConfigEnv): PluginConfigValidation => {
    // comment-checker must stay out of this boot: its hook flips a
    // process-wide module gate that later test files depend on seeing fresh.
    const config = OhMyOpenCodeConfigSchema.parse({
      disabled_hooks: ["comment-checker"],
      background_task: { syncPollTimeoutMs: 60000, taskCleanupDelayMs: 60000 },
      ...overrides,
    })
    return { valid: true, messages: [], warnings: [], path: null, config }
  }
}

// The goal store and the ulw TUI mirror write under the engine's project
// directory; HOME moves to a temp dir so the real user config and provider
// caches cannot leak into the goal resolution.
export async function withIsolatedContinuationEnvironment<T>(job: () => Promise<T>): Promise<T> {
  const saved = {
    home: process.env["HOME"],
    data: process.env["XDG_DATA_HOME"],
    cache: process.env["XDG_CACHE_HOME"],
    state: process.env["XDG_STATE_HOME"],
  }
  const root = mkdtempSync(join(tmpdir(), "omo-v2-continuation-"))
  process.env["HOME"] = root
  process.env["XDG_DATA_HOME"] = join(root, "data")
  process.env["XDG_CACHE_HOME"] = join(root, "cache")
  process.env["XDG_STATE_HOME"] = join(root, "state")
  try {
    return await job()
  } finally {
    releaseAllPromptAsyncReservationsForTesting()
    for (const [key, value] of Object.entries({
      HOME: saved.home,
      XDG_DATA_HOME: saved.data,
      XDG_CACHE_HOME: saved.cache,
      XDG_STATE_HOME: saved.state,
    })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
  }
}

export async function continuationBoot(configOverrides: Record<string, unknown> = {}): Promise<ContinuationBoot> {
  resetV2ProcessStateForTesting()
  const ctx = createFakeV2Context()
  const runtime = await startV2Runtime(ctx, {
    sideEffects: createFakeV2SideEffects(),
    engineDeps: { loadConfigChain: continuationConfigChain(configOverrides) },
  })
  return { ctx, runtime }
}

export async function stopContinuation(booted: ContinuationBoot): Promise<void> {
  await booted.runtime.stop()
}

// Completes every admitted prompt synchronously inside the fake store: the
// record leaves its busy state and the host-recorded user and assistant
// entries appear, so the gate's status check and the enforcer's message
// reads see a settled turn. The bind step closes the options-before-ctx cycle.
export function continuationCompletionOptions(answer: string): {
  readonly options: FakeV2ContextOptions
  readonly bind: (ctx: FakeV2Context) => void
} {
  let ctxRef: FakeV2Context | undefined
  return {
    options: {
      onPromptAdmission: (input) => {
        const record = ctxRef?.__sessions.get(input.sessionID)
        if (record === undefined) return
        record.busy = false
        record.info.time.busy = undefined
        record.info.time.idle = 1
        record.info.time.updated = (record.info.time.updated ?? 0) + 1
        record.context.push(
          { id: input.messageID, type: "user", time: { created: 1 }, text: input.text, files: [] },
          {
            id: `${input.messageID}a`,
            type: "assistant",
            agent: "sisyphus",
            model: { id: "gpt-fake", providerID: "openai" },
            content: [{ type: "text", text: answer }],
            finish: "stop",
            time: { created: 2, completed: 3 },
          },
        )
      },
    },
    bind: (ctx) => {
      ctxRef = ctx
    },
  }
}

// Seeds the plugin todo store through session metadata (the task-29 store),
// the way the registered todo tools write. The row stamp moves because the
// shim snapshot cache keys on it.
export async function seedSessionTodos(
  ctx: FakeV2Context,
  sessionID: string,
  todos: ReadonlyArray<{ content: string; status: string }>,
): Promise<void> {
  const record = ctx.__sessions.get(sessionID)
  if (record === undefined) throw new Error(`unknown session ${sessionID}`)
  const metadata = { ...(record.info.metadata ?? {}) }
  metadata["omo.todos"] = todos.map((todo, index) => ({
    content: todo.content,
    status: todo.status,
    priority: "medium",
    id: `${sessionID}:${String(index)}`,
  }))
  await ctx.session.update({ sessionID, metadata })
  record.info.time.updated = (record.info.time.updated ?? 0) + 1
}

type AssistantEntry = Extract<SessionMessageInfo, { type: "assistant" }>

// Seeds an assistant turn whose info carries the agent and model, the shape
// the compaction prompt-config resolver walks. The row stamp moves so the
// snapshot cache serves the new context.
export async function seedAssistantTurn(
  ctx: FakeV2Context,
  sessionID: string,
  messageID: string,
  answer: string,
): Promise<void> {
  const record = ctx.__sessions.get(sessionID)
  if (record === undefined) throw new Error(`unknown session ${sessionID}`)
  const entry: AssistantEntry = {
    id: messageID,
    type: "assistant",
    agent: "sisyphus",
    model: { id: "gpt-fake", providerID: "openai" },
    content: [{ type: "text", text: answer }],
    finish: "stop",
    time: { created: 5, completed: 6 },
  }
  ;(record.context as SessionMessageInfo[]).push(entry)
  record.info.time.updated = (record.info.time.updated ?? 0) + 1
}

// Fires the translated V1 idle event straight into the engine event handler,
// the only continuation trigger (task 19): the V2 event loop's session.idle
// path is the same handler, so the row drives the dispatch without the 5s
// event-loop gates.
export async function fireIdleEdge(booted: ContinuationBoot, sessionID: string): Promise<void> {
  await booted.runtime.engine.event?.({
    event: { type: "session.idle", properties: { sessionID } },
  } as Parameters<NonNullable<typeof booted.runtime.engine.event>>[0])
}

// Fires the host experimental.idle hook, the live 2.4 idle edge the task-32
// bridge turns into the V1 idle event.
export async function fireHostIdleHook(ctx: ContinuationBoot["ctx"], sessionID: string): Promise<void> {
  await ctx.__fire("session", "experimental.idle", { sessionID, background: [] })
}
