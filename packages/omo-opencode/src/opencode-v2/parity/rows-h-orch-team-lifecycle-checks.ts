import { expect } from "./bun-test-shim"

import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { loadRuntimeState } from "@oh-my-opencode/team-core/team-state-store/store"
import { createDelegationParent, toolContextOf } from "./rows-h-orch-delegation-checks"
import { unsafeCast } from "./rows-h-orch-background-checks"
import { createParityTeam, stopTeam, teamBoot, teamToolOf, TEAM_MEMBER, type TeamBoot } from "./rows-h-orch-team-checks"

// The shutdown and tasklist/query check bodies of the wave-4 H-ORCH team rows
// (plan task 34): the lifecycle tools move the durable state exactly like V1
// and the tasklist/query tools answer through the shim.

const REJECT_REASON = "parity still needs the member"

type ShutdownRequest = {
  readonly memberId: string
  readonly requesterName: string
  readonly approvedAt?: number
  readonly rejectedAt?: number
  readonly rejectedReason?: string
}

async function bootedTeamWithSecondMember(): Promise<{
  booted: TeamBoot
  teamRunId: string
  members: [string, string]
}> {
  const booted = await teamBoot()
  try {
    await createDelegationParent(booted.ctx)
    const create = teamToolOf(booted, "team_create")
    const launch = (await create.execute(
      {
        inline_spec: {
          name: "parity-shutdown-team",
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
    return { booted, teamRunId: teamRunId as string, members: [TEAM_MEMBER, "writer"] }
  } catch (error) {
    await stopTeam(booted)
    throw error
  }
}

export async function checkTeamShutdown(): Promise<void> {
  // given: a team with two members
  const { booted, teamRunId, members } = await bootedTeamWithSecondMember()
  const leadContext = toolContextOf(booted.ctx, new AbortController().signal, [])
  try {
    const request = teamToolOf(booted, "team_shutdown_request")
    const approve = teamToolOf(booted, "team_approve_shutdown")
    const reject = teamToolOf(booted, "team_reject_shutdown")
    // when: the lead requests shutdown of both members, then approves one and rejects the other
    for (const memberName of members) {
      await request.execute({ teamRunId, targetMemberName: memberName }, leadContext)
    }
    const afterRequest = await loadRuntimeState(teamRunId, booted.teamConfig)
    expect(afterRequest.shutdownRequests.length, "one shutdown request per member").toBe(2)
    await approve.execute({ teamRunId, memberName: members[0] as string }, leadContext)
    await reject.execute({ teamRunId, memberName: members[1] as string, reason: REJECT_REASON }, leadContext)
    // then: the member states moved the way V1 moves them
    const afterDecide = await loadRuntimeState(teamRunId, booted.teamConfig)
    const approvedState = afterDecide.members.find((member) => member.name === members[0])
    expect(approvedState?.status, "the approved member is shutdown_approved").toBe("shutdown_approved")
    const rejectedState = afterDecide.members.find((member) => member.name === members[1])
    expect(rejectedState?.status, "the rejected member keeps its runtime status").toBe("running")
    const requests = unsafeCast<ShutdownRequest[]>(afterDecide.shutdownRequests)
    const approvedRequest = requests.find((entry) => entry.memberId === members[0])
    expect(typeof approvedRequest?.approvedAt, "the approved request carries approvedAt").toBe("number")
    const rejectedRequest = requests.find((entry) => entry.memberId === members[1])
    expect(typeof rejectedRequest?.rejectedAt, "the rejected request carries rejectedAt").toBe("number")
    expect(rejectedRequest?.rejectedReason).toBe(REJECT_REASON)
  } finally {
    await stopTeam(booted)
    releaseAllPromptAsyncReservationsForTesting()
  }
}

export async function checkTeamTasksQuery(): Promise<void> {
  // given
  const booted = await teamBoot()
  try {
    await createDelegationParent(booted.ctx)
    const { teamRunId } = await createParityTeam(booted)
    const leadContext = toolContextOf(booted.ctx, new AbortController().signal, [])
    const taskCreate = teamToolOf(booted, "team_task_create")
    const taskList = teamToolOf(booted, "team_task_list")
    const taskGet = teamToolOf(booted, "team_task_get")
    const taskUpdate = teamToolOf(booted, "team_task_update")
    const status = teamToolOf(booted, "team_status")
    const list = teamToolOf(booted, "team_list")
    // when: the tasklist lifecycle runs through the shim
    const created = (await taskCreate.execute(
      { teamRunId, subject: "parity task", description: "prove the tasklist answers through the shim" },
      leadContext,
    )) as string
    const taskId =
      unsafeCast<{ taskId?: string; id?: string }>(JSON.parse(created))["taskId"] ??
      unsafeCast<{ id?: string }>(JSON.parse(created))["id"]
    expect(taskId, `team_task_create answers the task id: ${created}`).toBeDefined()
    const listed = (await taskList.execute({ teamRunId }, leadContext)) as string
    expect(listed).toContain("parity task")
    const got = (await taskGet.execute({ teamRunId, taskId: taskId as string }, leadContext)) as string
    expect(got).toContain("parity task")
    await taskUpdate.execute(
      { teamRunId, taskId: taskId as string, status: "claimed", owner: TEAM_MEMBER },
      leadContext,
    )
    const claimed = unsafeCast<{ task?: { status?: string } }>(
      JSON.parse((await taskGet.execute({ teamRunId, taskId: taskId as string }, leadContext)) as string),
    )
    expect(claimed?.task?.status, "the claim persisted through the atomic lock").toBe("claimed")
    // then: the query tools answer the run view through the shim
    const statusOut = (await status.execute({ teamRunId }, leadContext)) as string
    expect(statusOut).toContain(TEAM_MEMBER)
    expect(statusOut).toContain('"claimed":1')
    const listOut = (await list.execute({}, leadContext)) as string
    expect(listOut).toContain("parity-team")
  } finally {
    await stopTeam(booted)
    releaseAllPromptAsyncReservationsForTesting()
  }
}
