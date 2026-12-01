import { describe, expect, it } from "bun:test"

import { createFakeV2Context, type FakeV2Context } from "../../parity/fake-v2-context"
import { omoBtwContract } from "./contract-btw"
import { createBtwRpcChannel, v2BtwRpcAdapterRegistration } from "./server-side-btw"

// The omo-btw rpc channel server half (plan task 39) driven over the fake
// ctx rpc domain: the contract registers under the "omo-btw" id, create
// builds the side session with the btw metadata, prompt admits the queued
// question through the sanctioned prompt-raw seam (untagged), abort reports
// the interrupt, remove degrades to deleted:false when the host has no
// remove, and the adapter cleans up through the runtime subscription.

function fakeRuntime(): {
  readonly directory: string
  readonly engine: Record<string, never>
  readonly tracker: { releasedDeps: Set<never>; sharedHandles: [] }
  readonly abort: AbortController
  readonly subscriptions: Array<{ readonly stop: () => Promise<void> }>
  stopped: boolean
  readonly stop: () => Promise<void>
} {
  return {
    directory: "/tmp/fake-v2",
    engine: {},
    tracker: { releasedDeps: new Set<never>(), sharedHandles: [] },
    abort: new AbortController(),
    subscriptions: [],
    stopped: false,
    stop: () => Promise.resolve(),
  }
}

async function callOutput(ctx: FakeV2Context, method: string, input?: unknown): Promise<Record<string, unknown>> {
  const result = await ctx.rpc.call({ rpcID: "omo-btw", method, input })
  if (result.output === undefined || typeof result.output !== "object") {
    throw new Error(`omo-btw.${method} returned no output object`)
  }
  return result.output as Record<string, unknown>
}

describe("omo-btw rpc channel", () => {
  it("#given the fake ctx #when the channel registers #then the contract lands under the omo-btw id and create builds the btw session", async () => {
    // given
    const ctx = createFakeV2Context()
    const channel = await createBtwRpcChannel({ ctx })

    // when
    const output = await callOutput(ctx, "create", {
      title: "BTW · what changed?",
      agent: "sisyphus",
      model: { providerID: "openai", id: "gpt-5.4" },
      metadata: { parent_session_id: "ses_parent", boundary_message_id: "msg_done", version: 1 },
    })

    // then
    expect(output).toEqual({ id: "ses_1", title: "BTW · what changed?" })
    const created = ctx.__sessions.get("ses_1")
    expect(created?.info.metadata).toEqual({
      omo_btw_side: { parent_session_id: "ses_parent", boundary_message_id: "msg_done", version: 1 },
    })
    const registerCall = ctx.__calls.find((call) => call.op === "rpc.register")
    expect(registerCall?.args[0]).toBe(omoBtwContract)
    await channel.dispose()
  })

  it("#given a created side #when the question is prompted #then the admission is untagged and delivered", async () => {
    // given
    const ctx = createFakeV2Context()
    const channel = await createBtwRpcChannel({ ctx })
    await callOutput(ctx, "create", {
      title: "BTW",
      metadata: { parent_session_id: "ses_parent", boundary_message_id: "msg_done", version: 1 },
    })

    // when
    const output = await callOutput(ctx, "prompt", { sessionID: "ses_1", text: "what changed?" })

    // then
    expect(output).toEqual({ delivered: true })
    const record = ctx.__sessions.get("ses_1")
    expect(record?.prompts[0]?.payload.text).toBe("what changed?")
    expect(record?.prompts[0]?.payload.metadata?.omo?.internal).toBeUndefined()
    expect(ctx.__calls.some((call) => call.op === "session.prompt")).toBe(true)
    await channel.dispose()
  })

  it("#given a session #when abort and remove dispatch #then the fake answers flow through and a host without remove reports deleted:false", async () => {
    // given
    const ctx = createFakeV2Context()
    const channel = await createBtwRpcChannel({ ctx })
    await ctx.session.create({ id: "ses_live", title: "live" })
    const record = ctx.__sessions.get("ses_live")
    if (record === undefined) throw new Error("fake session missing")
    record.busy = true

    // when
    const aborted = await callOutput(ctx, "abort", { sessionID: "ses_live" })
    const removed = await callOutput(ctx, "remove", { sessionID: "ses_live" })

    // then the fake store has no remove, so the host-missing degradation holds
    expect(aborted).toEqual({ interrupted: true })
    expect(removed).toEqual({ deleted: false })
    expect(ctx.__sessions.get("ses_live")?.busy).toBe(false)
    await channel.dispose()
  })

  it("#given an unknown session #when prompt dispatches #then the caller observes the branded unavailable error", async () => {
    // given
    const ctx = createFakeV2Context()
    const channel = await createBtwRpcChannel({ ctx })

    // when
    const failed = ctx.rpc.call({ rpcID: "omo-btw", method: "prompt", input: { sessionID: "ses_missing", text: "hi" } })

    // then
    await expect(failed).rejects.toEqual({
      type: "unavailable",
      message: "omo-btw prompt failed",
      data: { message: "fake v2: unknown session ses_missing" },
    })
    await channel.dispose()
  })

  it("#given a malformed create input #when dispatch runs #then the invalid-input error answers and nothing is created", async () => {
    // given
    const ctx = createFakeV2Context()
    const channel = await createBtwRpcChannel({ ctx })

    // when
    const failed = ctx.rpc.call({ rpcID: "omo-btw", method: "create", input: { agent: "sisyphus" } })

    // then
    await expect(failed).rejects.toEqual({
      type: "unavailable",
      message: "omo-btw create input invalid",
      data: { message: "invalid input" },
    })
    expect(ctx.__sessions.size).toBe(0)
    await channel.dispose()
  })

  it("#given the adapter registration #when it runs against the fake runtime #then the subscription stops the channel", async () => {
    // given
    const ctx = createFakeV2Context()
    const runtime = fakeRuntime()

    // when
    await v2BtwRpcAdapterRegistration.register({ ctx, runtime })

    // then
    const registerCall = ctx.__calls.find((call) => call.op === "rpc.register")
    expect((registerCall?.args[0] as { id?: string }).id).toBe("omo-btw")
    expect(runtime.subscriptions).toHaveLength(1)
    await runtime.subscriptions[0]?.stop()
    const dispatch = ctx.rpc.call({ rpcID: "omo-btw", method: "abort", input: { sessionID: "ses_live" } })
    await expect(dispatch).rejects.toThrow()
  })
})
