import { expect } from "./bun-test-shim"

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ToolDefinition } from "@opencode-ai/plugin"

import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import type { OmoConfigEnv } from "@oh-my-opencode/omo-config-core"
import { loadRuntimeState } from "@oh-my-opencode/team-core/team-state-store/store"
import type { RuntimeState } from "@oh-my-opencode/team-core/types"
import type { TeamModeConfig } from "../../config/schema/team-mode"
import { TeamModeConfigSchema } from "../../config/schema/team-mode"
import { OhMyOpenCodeConfigSchema } from "../../config"
import type { PluginConfigValidation } from "../../config/validate"
import { startV2Runtime } from "../runtime/start-v2-runtime"
import type { V2Runtime } from "../runtime/stop-v2-runtime"
import { resetV2ProcessStateForTesting } from "../runtime/v2-runtime-deps"
import { createFakeV2Context, type FakeV2Context } from "./fake-v2-context"
import { createFakeV2SideEffects } from "./fake-v2-side-effects"
import { admissionsOnto, settleTurns, unsafeCast, waitForObservation } from "./rows-h-orch-background-checks"
import {
  childCompletionOptions,
  createDelegationParent,
  DELEGATION_PARENT,
  stopDelegation,
  toolContextOf,
} from "./rows-h-orch-delegation-checks"

// The team-mode harness of the wave-4 H-ORCH team rows (plan task 34): the
// real engine boots with team_mode.enabled over a throwaway teams base dir,
// the member prompt completes inside the fake store, and the twelve team_*
// tools plus the four team-session-event handlers run over the client shim.

export const TEAM_NAME = "parity-team"
export const TEAM_MEMBER = "scout"
const MEMBER_ANSWER = "team member parity answer"

export type TeamBoot = {
  readonly ctx: FakeV2Context
  readonly runtime: V2Runtime
  readonly teamConfig: TeamModeConfig
  readonly baseDir: string
}

export type TeamMemberView = {
  readonly name: string
  readonly sessionId?: string
  readonly status: string
  readonly pendingInjectedMessageIds: readonly string[]
}

function teamConfigChain(baseDir: string, tmuxVisualization = false) {
  // comment-checker must stay out of this boot: its hook flips a process-wide
  // module gate that later test files depend on seeing fresh.
  const config = OhMyOpenCodeConfigSchema.parse({
    disabled_hooks: ["comment-checker"],
    team_mode: {
      enabled: true,
      base_dir: baseDir,
      ...(tmuxVisualization ? { tmux_visualization: true } : {}),
    },
    background_task: { syncPollTimeoutMs: 60000, taskCleanupDelayMs: 60000 },
  })
  return (_directory: string, _environment?: OmoConfigEnv): PluginConfigValidation => ({
    valid: true,
    messages: [],
    warnings: [],
    path: null,
    config,
  })
}

export async function teamBoot(options?: { readonly tmuxVisualization?: boolean }): Promise<TeamBoot> {
  resetV2ProcessStateForTesting()
  const baseDir = mkdtempSync(join(tmpdir(), "omo-v2-team-rows-"))
  const teamConfig = TeamModeConfigSchema.parse({ enabled: true, base_dir: baseDir })
  const completion = childCompletionOptions(MEMBER_ANSWER)
  const ctx = createFakeV2Context(completion.options)
  completion.bind(ctx)
  let runtime: V2Runtime
  try {
    runtime = await startV2Runtime(ctx, {
      sideEffects: createFakeV2SideEffects(),
      engineDeps: { loadConfigChain: teamConfigChain(baseDir, options?.tmuxVisualization === true) },
    })
  } catch (error) {
    rmSync(baseDir, { recursive: true, force: true })
    throw error
  }
  return { ctx, runtime, teamConfig, baseDir }
}

export async function stopTeam(booted: TeamBoot): Promise<void> {
  try {
    await stopDelegation({ ctx: booted.ctx, runtime: booted.runtime, taskTool: teamToolOf(booted, "task") })
  } finally {
    releaseAllPromptAsyncReservationsForTesting()
    rmSync(booted.baseDir, { recursive: true, force: true })
  }
}

export function teamToolOf(booted: TeamBoot, name: string): ToolDefinition {
  const definition = booted.runtime.engine.tool?.[name]
  if (definition === undefined) throw new Error(`the engine carried no ${name} tool after boot`)
  return definition
}

function memberStateOf(state: RuntimeState, memberName = TEAM_MEMBER): TeamMemberView {
  const member = state.members.find((entry) => entry.name === memberName)
  expect(member, `member ${memberName} exists in the team state`).toBeDefined()
  return member as TeamMemberView
}

// Bounded state observation: the team state file is the durable member truth,
// so the wait re-reads it on a scheduler tick instead of a fixed sleep.
export async function waitForMemberStatus(
  booted: TeamBoot,
  teamRunId: string,
  status: string,
  memberName = TEAM_MEMBER,
): Promise<void> {
  const deadline = Date.now() + 4000
  for (;;) {
    const observed = memberStateOf(await loadRuntimeState(teamRunId, booted.teamConfig), memberName).status
    if (observed === status) return
    if (Date.now() >= deadline) throw new Error(`member ${memberName} never reached ${status} (saw ${observed})`)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

export async function createParityTeam(
  booted: TeamBoot,
): Promise<{ readonly teamRunId: string; readonly memberID: string }> {
  const create = teamToolOf(booted, "team_create")
  const launch = (await create.execute(
    {
      inline_spec: {
        name: TEAM_NAME,
        members: [
          { name: TEAM_MEMBER, kind: "subagent_type", subagent_type: "sisyphus", prompt: "stand by for parity work" },
        ],
      },
    },
    toolContextOf(booted.ctx, new AbortController().signal, []),
  )) as string
  const teamRunId = unsafeCast<{ teamRunId?: string }>(JSON.parse(launch))["teamRunId"]
  expect(teamRunId, `team_create answers the team run id: ${launch}`).toBeDefined()
  const memberID = await waitForObservation(() => {
    const id = [...booted.ctx.__sessions.keys()].find((candidate) => candidate !== DELEGATION_PARENT)
    return id
  }, "team member session")
  await waitForMemberStatus(booted, teamRunId as string, "running")
  return { teamRunId: teamRunId as string, memberID }
}

// The translated status event the 2.4.1 host emits when the member settles.
export function driveMemberIdle(ctx: FakeV2Context, memberID: string): void {
  ctx.__pushEvent({
    type: "session.status",
    created: Date.now(),
    data: { sessionID: memberID, status: { type: "idle" } },
  })
}
