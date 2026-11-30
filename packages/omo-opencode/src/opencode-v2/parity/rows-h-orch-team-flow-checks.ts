import { expect } from "./bun-test-shim"

import { existsSync } from "node:fs"
import { join } from "node:path"

import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { listUnreadMessages } from "@oh-my-opencode/team-core/team-mailbox/inbox"
import { loadRuntimeState } from "@oh-my-opencode/team-core/team-state-store/store"
import { admissionsOnto, settleTurns, unsafeCast, waitForObservation } from "./rows-h-orch-background-checks"
import { createDelegationParent, toolContextOf } from "./rows-h-orch-delegation-checks"
import {
  createParityTeam,
  driveMemberIdle,
  stopTeam,
  teamBoot,
  teamToolOf,
  waitForMemberStatus,
  TEAM_MEMBER,
  TEAM_NAME,
} from "./rows-h-orch-team-checks"

// The create and live-delivery check bodies of the wave-4 H-ORCH team rows
// (plan task 34); rows-h-orch-team-checks.ts holds the shared harness.

const LIVE_BODY = "live delivery parity body"
const SECOND_BODY = "second live parity body"

export async function checkTeamCreate(): Promise<void> {
  // given
  const booted = await teamBoot()
  try {
    await createDelegationParent(booted.ctx)
    // when
    const { teamRunId, memberID } = await createParityTeam(booted)
    // then: the team runtime directory and the routed member session exist
    expect(existsSync(join(booted.baseDir, "runtime", teamRunId, "state.json"))).toBe(true)
    expect(existsSync(join(booted.baseDir, "runtime", teamRunId, "inboxes", TEAM_MEMBER))).toBe(true)
    const state = await loadRuntimeState(teamRunId, booted.teamConfig)
    expect(state.teamName).toBe(TEAM_NAME)
    expect(state.status).toBe("active")
    expect(state.leadSessionId).toBe("ses_del_parent")
    const member = state.members.find((entry) => entry.name === TEAM_MEMBER)
    expect(member?.sessionId).toBe(memberID)
    expect(member?.status).toBe("running")
    expect(booted.ctx.__sessions.get(memberID)?.info.parentID).toBe("ses_del_parent")
    const admission = admissionsOnto(booted.ctx, memberID)[0] as { text?: string } | undefined
    expect(admission?.text).toContain(`Team: ${TEAM_NAME}`)
    expect(admission?.text).toContain(`Member: ${TEAM_MEMBER}`)
  } finally {
    await stopTeam(booted)
  }
}

export async function checkTeamLiveOnce(): Promise<void> {
  // given: a member the status handler already flipped to idle
  const booted = await teamBoot()
  try {
    await createDelegationParent(booted.ctx)
    const { teamRunId, memberID } = await createParityTeam(booted)
    driveMemberIdle(booted.ctx, memberID)
    await waitForMemberStatus(booted, teamRunId, "idle")
    // The spawn admission's post-dispatch hold covers the first seconds of
    // member life; an established idle member is past it, and the testing
    // release models exactly that elapsed time.
    releaseAllPromptAsyncReservationsForTesting()
    const send = teamToolOf(booted, "team_send_message")
    const sendContext = toolContextOf(booted.ctx, new AbortController().signal, [])
    // when: the first message rides live delivery through the gate
    await send.execute({ teamRunId, to: TEAM_MEMBER, body: LIVE_BODY }, sendContext)
    await waitForObservation(
      () => (admissionsOnto(booted.ctx, memberID).length > 1 ? true : undefined),
      "live delivery admission",
    )
    await settleTurns()
    // then: exactly one admission on top of the spawn prompt, carrying the envelope body
    const afterFirst = admissionsOnto(booted.ctx, memberID)
    expect(afterFirst.length, "the spawn prompt plus exactly one live delivery").toBe(2)
    expect((afterFirst[1] as { text?: string } | undefined)?.text).toContain(LIVE_BODY)
    // when: a second message inside the hold window
    await send.execute({ teamRunId, to: TEAM_MEMBER, body: SECOND_BODY }, sendContext)
    await settleTurns()
    // then: the hold window refuses it, no further admission of any message
    expect(
      admissionsOnto(booted.ctx, memberID).length,
      "the second message is not admitted inside the hold window",
    ).toBe(2)
    const unread = await listUnreadMessages(teamRunId, TEAM_MEMBER, booted.teamConfig)
    expect(
      unread.some((message) => message.body === SECOND_BODY),
      "the second message waits in the mailbox",
    ).toBe(true)
  } finally {
    await stopTeam(booted)
  }
}
