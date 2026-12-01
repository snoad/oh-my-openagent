import { expect } from "./bun-test-shim"

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ToolContext, ToolDefinition } from "@opencode-ai/plugin"

import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import type { OmoConfigEnv } from "@oh-my-opencode/omo-config-core"
import { OhMyOpenCodeConfigSchema } from "../../config"
import type { PluginConfigValidation } from "../../config/validate"
import { applySessionPromptParams } from "../../shared/session-prompt-params-helpers"
import { clearSessionPromptParams } from "../../shared/session-prompt-params-state"
import { __resetTimingConfig, __setTimingConfig } from "../../tools/delegate-task/timing"
import { createV2ClientShim } from "../client/v2-client-shim"
import { startV2Runtime } from "../runtime/start-v2-runtime"
import type { V2Runtime } from "../runtime/stop-v2-runtime"
import { resetV2ProcessStateForTesting } from "../runtime/v2-runtime-deps"
import { createFakeV2Context, type FakeV2Context, type FakeV2ContextOptions } from "./fake-v2-context"
import { createFakeV2SideEffects } from "./fake-v2-side-effects"

// The shared harness of the wave-4 H-ORCH delegation rows (plan task 30):
// the delegation lanes run the REAL engine task tool execute against the
// fake ctx through the shim, with the environment isolated to a temp home so
// the machine's real user config and provider caches cannot leak into the
// category resolution. The sync-lane and category-lane check bodies live in
// rows-h-orch-delegation-lane-checks.ts; rows-h-orch-delegation.ts holds the
// row ledger.

export const DELEGATION_PARENT = "ses_del_parent"
export const DELEGATION_ANSWER = "child parity answer"

export type DelegationBoot = {
  readonly ctx: FakeV2Context
  readonly runtime: V2Runtime
  readonly taskTool: ToolDefinition
}

export type MetadataCall = { readonly title?: string; readonly metadata?: Record<string, unknown> }

function delegationConfigChain(_directory: string, _environment?: OmoConfigEnv): PluginConfigValidation {
  // comment-checker must stay out of this boot: its hook flips a process-wide
  // module gate that later test files depend on seeing fresh.
  const config = OhMyOpenCodeConfigSchema.parse({
    disabled_hooks: ["comment-checker"],
    background_task: { syncPollTimeoutMs: 60000, taskCleanupDelayMs: 60000 },
  })
  return { valid: true, messages: [], warnings: [], path: null, config }
}

// The real user config on a dev machine carries agent overrides and the
// provider caches carry real models; the delegation resolution must see a
// cold machine, so HOME and the XDG roots move to a temp dir for the run.
export async function withIsolatedDelegationEnvironment<T>(job: () => Promise<T>): Promise<T> {
  const saved = {
    home: process.env["HOME"],
    data: process.env["XDG_DATA_HOME"],
    cache: process.env["XDG_CACHE_HOME"],
    state: process.env["XDG_STATE_HOME"],
  }
  const root = mkdtempSync(join(tmpdir(), "omo-v2-delegation-"))
  process.env["HOME"] = root
  process.env["XDG_DATA_HOME"] = join(root, "data")
  process.env["XDG_CACHE_HOME"] = join(root, "cache")
  process.env["XDG_STATE_HOME"] = join(root, "state")
  __setTimingConfig({ POLL_INTERVAL_MS: 5 })
  try {
    return await job()
  } finally {
    __resetTimingConfig()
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

export async function delegationBoot(options?: FakeV2ContextOptions): Promise<DelegationBoot> {
  resetV2ProcessStateForTesting()
  const ctx = createFakeV2Context(options)
  const runtime = await startV2Runtime(ctx, {
    sideEffects: createFakeV2SideEffects(),
    engineDeps: { loadConfigChain: delegationConfigChain },
  })
  const taskTool = runtime.engine.tool?.["task"]
  if (taskTool === undefined) throw new Error("the engine carried no task tool after boot")
  return { ctx, runtime, taskTool }
}

export async function stopDelegation(booted: DelegationBoot): Promise<void> {
  await booted.runtime.stop()
}

// Completes every admitted prompt synchronously inside the fake store: the
// child record leaves its busy state and the host-recorded user and
// assistant entries appear, which is exactly what the shim snapshot and the
// V1 poller read. The bind step closes the options-before-ctx cycle.
export function childCompletionOptions(answer: string): {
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
        record.context.push(
          { id: input.messageID, type: "user", time: { created: 1 }, text: input.text, files: [] },
          {
            id: `${input.messageID}a`,
            type: "assistant",
            agent: "explore",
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

export function toolContextOf(ctx: FakeV2Context, abort: AbortSignal, metadataCalls: MetadataCall[]): ToolContext {
  return {
    sessionID: DELEGATION_PARENT,
    messageID: "msg_del_parent_turn",
    agent: "sisyphus",
    directory: ctx.location.directory,
    worktree: ctx.location.directory,
    abort,
    metadata: (input) => {
      metadataCalls.push(input)
    },
    ask: async () => {},
  }
}

export function callOps(ctx: FakeV2Context, op: string): number {
  return ctx.__calls.filter((call) => call.op === op).length
}

export function childSessionIDOf(ctx: FakeV2Context): string {
  const childID = [...ctx.__sessions.keys()].find((id) => id !== DELEGATION_PARENT)
  if (childID === undefined) throw new Error("the delegation created no child session")
  return childID
}

export async function createDelegationParent(ctx: FakeV2Context): Promise<void> {
  await ctx.session.create({ id: DELEGATION_PARENT, title: "delegation parent" })
}
