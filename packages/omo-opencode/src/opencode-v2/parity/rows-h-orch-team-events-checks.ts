import { expect } from "./bun-test-shim"

import { existsSync } from "node:fs"
import { join } from "node:path"

import { listUnreadMessages } from "@oh-my-opencode/team-core/team-mailbox/inbox"
import { loadRuntimeState } from "@oh-my-opencode/team-core/team-state-store/store"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { createDelegationParent, DELEGATION_PARENT, toolContextOf } from "./rows-h-orch-delegation-checks"
import { admissionsOnto, settleTurns, unsafeCast, waitForObservation } from "./rows-h-orch-background-checks"
import {
  createParityTeam,
  driveMemberIdle,
  stopTeam,
  teamBoot,
  teamToolOf,
  waitForMemberStatus,
  TEAM_MEMBER,
  type TeamBoot,
} from "./rows-h-orch-team-checks"

// The team event handler check bodies of the wave-4 H-ORCH team rows (plan
// task 34): the four direct handlers run inside the real V1 engine event
// handler from the events the 2.4.1 translator synthesizes.

const MEMBER_ERROR_TEXT = "team member parity boom"

type TeamLeadTeam = {
  readonly booted: TeamBoot
  readonly teamRunId: string
  readonly memberID: string
  readonly leadMemberName: string
}

// A team whose lead member reuses the caller session, so the member error
// notification has a leader to land on (V1 notifies agentType leader only).
async function bootedTeamWithLead(): Promise<TeamLeadTeam> {
  const booted = await teamBoot()
  try {
    await createDelegationParent(booted.ctx)
    const create = teamToolOf(booted, "team_create")
    const launch = (await create.execute(
      {
        inline_spec: {
          name: "parity-lead-team",
          leadAgentId: "writer",
          members: [
            { name: TEAM_MEMBER, kind: "subagent_type", subagent_type: "sisyphus", prompt: "stand by for parity work" },
            {
              name: "writer",
              kind: "subagent_type",
              subagent_type: "sisyphus-junior",
              prompt: "stand by for parity work",
            },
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
    return { booted, teamRunId: teamRunId as string, memberID: memberID as string, leadMemberName: "writer" }
  } catch (error) {
    await stopTeam(booted)
    throw error
  }
}

function pushFailure(ctx: TeamBoot["ctx"], memberID: string, type: string): void {
  ctx.__pushEvent({
    type,
    created: Date.now(),
    data: { sessionID: memberID, error: { type: "provider.transport", message: MEMBER_ERROR_TEXT, status: 502 } },
  })
}

export async function checkTeamMemberErrorOnce(): Promise<void> {
  // given: the host reports one failure twice (step then execution, same error)
  const { booted, teamRunId, memberID, leadMemberName } = await bootedTeamWithLead()
  try {
    pushFailure(booted.ctx, memberID, "session.step.failed")
    pushFailure(booted.ctx, memberID, "session.execution.failed")
    // when: the translator collapses the repeat into one session.error
    await waitForMemberStatus(booted, teamRunId, "errored")
    await settleTurns()
    // then: exactly one lead announcement, one errored member, no member prompt
    const state = await loadRuntimeState(teamRunId, booted.teamConfig)
    expect(memberStateStatus(state)).toBe("errored")
    const leadInbox = await listUnreadMessages(teamRunId, leadMemberName, booted.teamConfig)
    const announcements = leadInbox.filter((message) => message.body.includes("entered an error state"))
    expect(announcements.length, "the member error notifies the lead exactly once").toBe(1)
    expect(admissionsOnto(booted.ctx, memberID).length, "the error handler never prompts the member again").toBe(1)
  } finally {
    await stopTeam(booted)
  }
}

function memberStateStatus(state: { members: Array<{ name: string; status: string }> }): string {
  const member = state.members.find((entry) => entry.name === TEAM_MEMBER)
  expect(member, "the errored member exists").toBeDefined()
  return (member as { status: string }).status
}

export async function checkTeamStatusWake(): Promise<void> {
  // given: an unread message that cannot ride live delivery (member still running)
  const booted = await teamBoot()
  try {
    await createDelegationParent(booted.ctx)
    const { teamRunId, memberID } = await createParityTeam(booted)
    const send = teamToolOf(booted, "team_send_message")
    const leadContext = toolContextOf(booted.ctx, new AbortController().signal, [])
    await send.execute({ teamRunId, to: TEAM_MEMBER, body: "mailbox wake parity body" }, leadContext)
    await settleTurns()
    const beforeIdle = admissionsOnto(booted.ctx, memberID)
    expect(beforeIdle.length, "a busy recipient takes no live delivery").toBe(1)
    // the spawn hold must be gone before the idle edge, or the wake hint
    // would be gated exactly once with no retry
    releaseAllPromptAsyncReservationsForTesting()
    // when: the translated status event idles the member
    driveMemberIdle(booted.ctx, memberID)
    await waitForMemberStatus(booted, teamRunId, "idle")
    // then: the idle wake hint admits exactly one wake prompt through the gate
    await waitForObservation(
      () => (admissionsOnto(booted.ctx, memberID).length > 1 ? true : undefined),
      "wake hint admission",
    )
    await settleTurns()
    const admissions = admissionsOnto(booted.ctx, memberID)
    expect(admissions.length, "one team prompt plus one wake hint, never more").toBe(2)
    const wake = unsafeCast<{ text?: string }>(admissions[1])
    expect(wake?.text).toContain("new team messages")
    // when: the lead session is deleted
    booted.ctx.__pushEvent({ type: "session.deleted", created: Date.now(), data: { sessionID: DELEGATION_PARENT } })
    // then: the lead orphan handler orphan-cleans the team runtime directory
    await waitForObservation(
      () => (existsSync(join(booted.baseDir, "runtime", teamRunId)) ? undefined : true),
      "lead orphan cleanup",
    )
    expect(existsSync(join(booted.baseDir, "runtime", teamRunId))).toBe(false)
  } finally {
    await stopTeam(booted)
  }
}
