import { expect } from "./bun-test-shim"

import {
  childSessionIDOf,
  createDelegationParent,
  DELEGATION_PARENT,
  delegationBoot,
  MetadataCall,
  stopDelegation,
  toolContextOf,
  type DelegationBoot,
} from "./rows-h-orch-delegation-checks"
import { waitForObservation } from "./rows-h-orch-background-checks"

// H-RELOAD wave-4 row body: a runtime stop with a live background manager
// aborts the tracked child through the shim abort (the dispose path owns the
// manager shutdown), which is the reload drain observable on the wire.
export async function checkReloadDrainsBackgroundManager(): Promise<void> {
  // given: a busy background child nobody completes
  const booted = await delegationBoot()
  const ctx = booted.ctx
  const metadataCalls: MetadataCall[] = []
  await createDelegationParent(ctx)
  const controller = new AbortController()
  const launch = (await booted.taskTool.execute(
    {
      subagent_type: "explore",
      description: "reload drain probe",
      prompt: "never answer",
      run_in_background: true,
    },
    toolContextOf(ctx, controller.signal, metadataCalls),
  )) as string
  const childID = await waitForObservation(() => childSessionIDOf(ctx), "background child session")
  expect(ctx.__sessions.get(childID)?.info.parentID).toBe(DELEGATION_PARENT)

  // when
  await booted.runtime.stop()

  // then
  const interrupts = ctx.__calls.filter((call) => call.op === "session.interrupt")
  expect(
    interrupts.some((call) => (call.args[0] as { sessionID?: string })?.sessionID === childID),
    "the runtime stop aborts the tracked background child",
  ).toBe(true)
  expect(launch).toContain("reload drain probe")
}
