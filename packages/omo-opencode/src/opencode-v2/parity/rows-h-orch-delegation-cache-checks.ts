import { expect } from "./bun-test-shim"

import { createV2ClientShim } from "../client/v2-client-shim"
import { createFakeV2Context } from "./fake-v2-context"
import { assistantEntry, userEntry } from "./rows-h-orch-delegation-continuation-checks"

// The stale-snapshot check (plan task 30, live attempt-2 run 1): the V1 task
// tool's sync poller fetches messages through the shim on its first poll,
// which lands before the admitted execution finishes whenever the child runs
// slower than one poll interval. The snapshot cache must notice the row
// stamps moving and refetch, or the poller serves the pre-execution snapshot
// forever and the parent hangs until a bound kills it.

const SESSION = "ses_cont_cache"

async function checkContinuationSnapshotRefresh(): Promise<void> {
  // given: a session whose messages were read once before its execution ran
  const ctx = createFakeV2Context()
  const shim = createV2ClientShim(ctx, { promptWaitPollMs: 1 })
  await ctx.session.create({ id: SESSION })
  const before = await shim.session.messages({ path: { id: SESSION }, query: { limit: 100 } })
  expect((before.data ?? []).length).toBe(0)

  // when: the host executes the turn and stamps the row
  const record = ctx.__sessions.get(SESSION)
  if (record === undefined) throw new Error("the seeded session is missing")
  record.busy = true
  record.info.time.busy = Date.now()
  record.info.time.updated = Date.now()
  record.context.push(userEntry(`${SESSION}-u`, "second run"), assistantEntry(`${SESSION}-a`, "second answer"))
  record.busy = false
  record.info.time.busy = undefined
  record.info.time.idle = Date.now()
  record.info.time.updated = Date.now()
  record.info.outcome = "succeeded"

  // then: the next read serves the completed assistant, not the cached
  // pre-execution snapshot
  const after = await shim.session.messages({ path: { id: SESSION }, query: { limit: 100 } })
  const texts = (after.data ?? [])
    .map((pair) => pair.parts ?? [])
    .flat()
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("\n")
  expect(texts).toContain("second answer")
}

export async function checkDelegationContinuationSnapshotRefresh(): Promise<void> {
  await checkContinuationSnapshotRefresh()
}
