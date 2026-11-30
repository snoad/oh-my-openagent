import { expect } from "./bun-test-shim"

import type { OhMyOpenCodeConfig } from "../../config"

import type { FakeV2Context } from "./fake-v2-context"
import { unsafeCast, waitForObservation, settleTurns } from "./rows-h-orch-background-checks"
import { bootToolFamilyEngine, stopToolFamilyBoot, type ToolFamilyBoot } from "./rows-h-reg-tools"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"

// The real-engine check bodies of the wave-4 H-ORCH openclaw rows (plan task
// 35): the outbound dispatch fires on the translated session.created,
// session.idle and session.deleted events and POSTs the wake payload to a
// local test endpoint. rows-h-orch-openclaw.ts holds the row ledger.

const OPENCLAW_SESSION = "ses_openclaw"

type RecordedWake = { readonly event?: unknown; readonly sessionId?: unknown }

function openclawGatewayOverride(url: string): (config: OhMyOpenCodeConfig) => OhMyOpenCodeConfig {
  return (config) =>
    unsafeCast<OhMyOpenCodeConfig>({
      ...config,
      openclaw: {
        enabled: true,
        gateways: { probe: { type: "http", url, timeout: 2000 } },
        hooks: {
          "session-start": { enabled: true, gateway: "probe", instruction: "session started for {{sessionId}}" },
          stop: { enabled: true, gateway: "probe", instruction: "session idle for {{sessionId}}" },
          "session-end": { enabled: true, gateway: "probe", instruction: "session deleted for {{sessionId}}" },
        },
      },
    })
}

// One local HTTP endpoint per check: it records the wake payloads and answers
// plain text so no reply-correlation registry entry is ever written.
async function startWakeRecorder(): Promise<{
  readonly url: string
  readonly wakes: RecordedWake[]
  readonly stop: () => Promise<void>
}> {
  const wakes: RecordedWake[] = []
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (request.method === "POST") {
        try {
          wakes.push(unsafeCast<RecordedWake>(await request.json()))
        } catch {
          wakes.push({})
        }
      }
      return new Response("ok")
    },
  })
  return {
    url: `http://127.0.0.1:${String(server.port)}/wake`,
    wakes,
    stop: async () => {
      await server.stop(true)
    },
  }
}

async function pushOpenclawEvent(ctx: FakeV2Context, type: string, sessionID: string): Promise<void> {
  ctx.__pushEvent({ type, data: { sessionID, title: "openclaw parity probe" } })
  await settleTurns(10)
}

async function checkOpenclawDispatchesTranslatedEvents(): Promise<void> {
  // given
  const recorder = await startWakeRecorder()
  const boot = await bootToolFamilyEngine(openclawGatewayOverride(recorder.url))
  try {
    await boot.ctx.session.create({ id: OPENCLAW_SESSION })

    // when
    await pushOpenclawEvent(boot.ctx, "session.created", OPENCLAW_SESSION)
    const startWake = await waitForObservation(
      () => recorder.wakes.find((wake) => wake.event === "session-start"),
      "session-start wake",
    )
    await pushOpenclawEvent(boot.ctx, "session.idle", OPENCLAW_SESSION)
    const idleWake = await waitForObservation(
      () => recorder.wakes.find((wake) => wake.event === "stop"),
      "stop wake",
    )
    await pushOpenclawEvent(boot.ctx, "session.deleted", OPENCLAW_SESSION)
    const endWake = await waitForObservation(
      () => recorder.wakes.find((wake) => wake.event === "session-end"),
      "session-end wake",
    )

    // then
    expect(startWake?.sessionId, "the session-start wake lost the session id").toBe(OPENCLAW_SESSION)
    expect(idleWake?.sessionId, "the stop wake lost the session id").toBe(OPENCLAW_SESSION)
    expect(endWake?.sessionId, "the session-end wake lost the session id").toBe(OPENCLAW_SESSION)
    expect(recorder.wakes, "the three translated events produced extra wakes").toHaveLength(3)
  } finally {
    await stopToolFamilyBoot(boot)
    await recorder.stop()
    releaseAllPromptAsyncReservationsForTesting()
  }
}

async function checkOpenclawOffDispatchesNothing(): Promise<void> {
  // given: the default config leaves openclaw absent
  const recorder = await startWakeRecorder()
  const boot = await bootToolFamilyEngine()
  try {
    // when
    await boot.ctx.session.create({ id: OPENCLAW_SESSION })
    for (const type of ["session.created", "session.idle", "session.deleted"]) {
      await pushOpenclawEvent(boot.ctx, type, OPENCLAW_SESSION)
    }
    await settleTurns(40)

    // then
    expect(recorder.wakes, "the gated-off boot dispatched an openclaw wake").toHaveLength(0)
  } finally {
    await stopToolFamilyBoot(boot)
    await recorder.stop()
    releaseAllPromptAsyncReservationsForTesting()
  }
}

export { OPENCLAW_SESSION as OPENCLAW_PROBE_SESSION, checkOpenclawDispatchesTranslatedEvents, checkOpenclawOffDispatchesNothing }
