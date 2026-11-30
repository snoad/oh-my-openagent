import { expect } from "./bun-test-shim"

import type { TmuxCommandResult } from "@oh-my-opencode/tmux-core"
import { createTeamLayout } from "@oh-my-opencode/team-core/team-layout-tmux/layout"
import { loadRuntimeState } from "@oh-my-opencode/team-core/team-state-store/store"
import { createDelegationParent, DELEGATION_PARENT } from "./rows-h-orch-delegation-checks"
import { unsafeCast } from "./rows-h-orch-background-checks"
import { createParityTeam, stopTeam, teamBoot, teamToolOf, TEAM_MEMBER, type TeamBoot } from "./rows-h-orch-team-checks"

// The tool-gating and tmux-layout check bodies of the wave-4 H-ORCH team rows
// (plan task 34): the gating veto runs through the real composed engine
// handler; the tmux layout skips cleanly at every hermetic gate and runs its
// full command sequence over injected team-core deps.

type EngineToolGateInput = { readonly tool: string; readonly sessionID: string; readonly callID: string }
type EngineToolGateHandler = (input: EngineToolGateInput, output: { args: Record<string, unknown> }) => Promise<void>

async function bootedTeam(): Promise<{ booted: TeamBoot; teamRunId: string; memberID: string }> {
  const booted = await teamBoot()
  try {
    await createDelegationParent(booted.ctx)
    const { teamRunId, memberID } = await createParityTeam(booted)
    return { booted, teamRunId, memberID }
  } catch (error) {
    await stopTeam(booted)
    throw error
  }
}

async function gateErrorOf(
  booted: TeamBoot,
  input: EngineToolGateInput,
  args: Record<string, unknown>,
): Promise<unknown> {
  const handler = booted.runtime.engine["tool.execute.before"]
  expect(typeof handler, "the engine composed a tool.execute.before handler").toBe("function")
  try {
    await unsafeCast<EngineToolGateHandler>(handler)(input, { args })
    return undefined
  } catch (error) {
    return error
  }
}

export async function checkTeamGating(): Promise<void> {
  // given: a member session registered on the team
  const { booted, teamRunId, memberID } = await bootedTeam()
  try {
    // when / then: the member is vetoed on nested creation and lead-only tools
    const createRejection = await gateErrorOf(
      booted,
      { tool: "team_create", sessionID: memberID, callID: "call_gate_create" },
      {},
    )
    expect(createRejection instanceof Error, "the gate vetoes nested team_create").toBe(true)
    expect((createRejection as Error).message).toContain("already a participant")
    const memberDelete = await gateErrorOf(
      booted,
      { tool: "team_delete", sessionID: memberID, callID: "call_gate_delete" },
      { teamRunId },
    )
    expect(memberDelete instanceof Error, "the gate vetoes a member on the lead-only delete").toBe(true)
    expect((memberDelete as Error).message).toContain("lead-only")
    const leadDelete = await gateErrorOf(
      booted,
      { tool: "team_delete", sessionID: DELEGATION_PARENT, callID: "call_gate_delete_lead" },
      { teamRunId },
    )
    expect(leadDelete, "the lead passes the gate for its own team").toBeUndefined()
    // then: the gate left the team intact and team_list passes for the member
    await gateErrorOf(booted, { tool: "team_list", sessionID: memberID, callID: "call_gate_list" }, {})
    const state = await loadRuntimeState(teamRunId, booted.teamConfig)
    expect(state.status).toBe("active")
  } finally {
    await stopTeam(booted)
  }
}

type LayoutDeps = Parameters<typeof createTeamLayout>[3]

const FAKE_TMUX_MGR = unsafeCast<Parameters<typeof createTeamLayout>[2]>({ getServerUrl: () => "http://127.0.0.1:1" })

function tmuxResult(output: string): TmuxCommandResult {
  return { success: true, output, stdout: output, stderr: "", exitCode: 0 }
}

function recordingLayoutDeps(commands: string[][]): LayoutDeps {
  let splitCount = 0
  return {
    runTmuxCommand: async (_tmuxPath: string, args: Array<string>): Promise<TmuxCommandResult> => {
      commands.push(args)
      if (args[0] === "list-panes") return tmuxResult("%0\n")
      if (args[0] === "split-window") {
        splitCount += 1
        return tmuxResult(`%${String(splitCount)}\n`)
      }
      return tmuxResult("")
    },
    isServerRunning: async () => true,
    getTmuxPath: async () => "tmux",
    resolveCallerTmuxSession: async () => ({ sessionId: "$0", paneId: "%0", windowTarget: "parity:0" }),
    log: () => {},
  } as LayoutDeps
}

const LAYOUT_MEMBERS = [{ name: TEAM_MEMBER, sessionId: "ses_parity", worktreePath: "/tmp/parity-team-worktree" }]

export async function checkTeamTmux(): Promise<void> {
  // given: the tmux environment facts this process carries
  const savedTmux = process.env["TMUX"]
  const commands: string[][] = []
  try {
    // when: visualization is on but the process runs outside tmux
    delete process.env["TMUX"]
    const withoutEnv = await teamBoot({ tmuxVisualization: true })
    try {
      await createDelegationParent(withoutEnv.ctx)
      const first = await createParityTeam(withoutEnv)
      const state = await loadRuntimeState(first.teamRunId, withoutEnv.teamConfig)
      // then: the team still activates and the layout skipped cleanly
      expect(state.status).toBe("active")
      expect(state.tmuxLayout).toBeUndefined()
    } finally {
      await stopTeam(withoutEnv)
    }
    // when: the process carries the tmux environment, the layout gates open
    process.env["TMUX"] = "parity-window"
    // when: tmux exists but the binary cannot resolve, the layout skips cleanly
    const withoutBinary = await createTeamLayout("parity-run", LAYOUT_MEMBERS, FAKE_TMUX_MGR, {
      ...recordingLayoutDeps(commands),
      getTmuxPath: async () => null,
    } as LayoutDeps)
    expect(withoutBinary, "a missing tmux binary skips the layout cleanly").toBeNull()
    // when: the tmux gates all open, the layout runs its full command sequence
    const layout = await createTeamLayout("parity-run", LAYOUT_MEMBERS, FAKE_TMUX_MGR, recordingLayoutDeps(commands))
    // then: the pane landed, titled, optioned and attached
    expect(layout).not.toBeNull()
    expect(layout?.focusPanesByMember[TEAM_MEMBER]).toBe("%1")
    expect(layout?.focusWindowId).toBe("parity:0")
    const verbs = commands.map((args) => args[0])
    for (const verb of ["split-window", "select-pane", "set-option", "send-keys", "select-layout", "resize-pane"]) {
      expect(verbs.includes(verb), `the layout ran ${verb}`).toBe(true)
    }
  } finally {
    if (savedTmux === undefined) delete process.env["TMUX"]
    else process.env["TMUX"] = savedTmux
  }
}
