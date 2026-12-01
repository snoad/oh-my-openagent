import { beforeEach, describe, expect, test } from "bun:test"

import {
  admit,
  bootedRuntime,
  captureConsoleWarn,
  configureDefaultModel,
  createManualClock,
  fakeContext,
  freshObservation,
  landProviderPackage,
  materializeModel,
  pollTick,
  realEngineWithPipelineProbe,
} from "./first-session-model-gate-probes"
import { resetV2ProcessStateForTesting } from "./v2-runtime-deps"

// The quiet rule on top of the served-default readiness check (the round-7
// decision): the gate released on a correct observation and the runner read
// inside a host config replay 20 ms later, so readiness alone cannot protect
// the resolution. The gate releases only when the served default is the
// configured pair with a package AND the registry has been quiet for 2000 ms,
// where quiet means no replay start (a plugin config hook run) and no
// provider.updated or model.updated event in the last 2000 ms; never observed
// counts as quiet. The tests mark the runtime's churn tracker directly on the
// hand-advanced clock: a mark 300 ms ago keeps the admission waiting, a mark
// 2000 ms ago releases with quiet= on the release line, marks every 600 ms
// hold through the whole bound and the loud bound line names lastReplayAgo,
// and a registry event 500 ms ago holds with no config hook run at all.

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

async function bootServedDefault(
  observed: ReturnType<typeof freshObservation>,
  manual: ReturnType<typeof createManualClock>,
) {
  const ctx = fakeContext()
  const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
  await configureDefaultModel(ctx, "openai", "gpt-fake")
  await materializeModel(ctx, "openai", "gpt-fake")
  await landProviderPackage(ctx, "openai", "aisdk:openai")
  return { ctx, runtime }
}

describe("first-session model gate quiet rule", () => {
  test("#given the configured default served and packaged and a replay marked 300 ms ago #when polled #then the admission keeps waiting", async () => {
    const manual = createManualClock()
    const observed = freshObservation()
    const { ctx, runtime } = await bootServedDefault(observed, manual)
    try {
      await ctx.session.create({ id: "ses_model_h" })
      const admitted = admit(ctx, "h")
      runtime.firstSessionChurnTracker?.markReplayStart()
      await pollTick(manual)
      expect(observed.ran, "the admission still waits 250 ms into the replay mark").toBe(false)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits 500 ms into the replay mark").toBe(false)
      for (let tick = 0; tick < 6; tick += 1) await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded once the mark aged past the quiet window").toBe(true)
    } finally {
      await runtime.stop()
    }
  })

  test("#given the replay marked 2000 ms ago and nothing since #when polled #then the admission proceeds and the release line carries quiet=2000 or more", async () => {
    const manual = createManualClock()
    const observed = freshObservation()
    const { ctx, runtime } = await bootServedDefault(observed, manual)
    try {
      await ctx.session.create({ id: "ses_model_i" })
      runtime.firstSessionChurnTracker?.markReplayStart()
      for (let tick = 0; tick < 8; tick += 1) await pollTick(manual)
      const warned = captureConsoleWarn()
      const admitted = admit(ctx, "i")
      await pollTick(manual)
      await admitted
      warned.restore()
      expect(observed.ran, "the admission proceeded on the aged mark").toBe(true)
      const releases = warned.lines.filter((line) => line.includes("first-session model gate: released after"))
      expect(releases, "exactly one release line").toHaveLength(1)
      expect(releases[0], "the release line names the served reason").toContain("reason=served")
      const quiet = /quiet=(\d+|never)/.exec(releases[0] ?? "")
      expect(quiet, "the release line carries quiet=").not.toBeNull()
      const quietMs = quiet?.[1] === undefined || quiet[1] === "never" ? -1 : Number(quiet[1])
      expect(quietMs, "the release line names quiet 2000 ms or more").toBeGreaterThanOrEqual(2000)
    } finally {
      await runtime.stop()
    }
  })

  test("#given replays marked every 600 ms for the whole bound #when the bound elapses #then the loud line names lastReplayAgo and 10000ms and nothing rejects", async () => {
    const manual = createManualClock()
    const observed = freshObservation()
    const { ctx, runtime } = await bootServedDefault(observed, manual)
    const warned = captureConsoleWarn()
    try {
      await ctx.session.create({ id: "ses_model_j" })
      const churn = runtime.firstSessionChurnTracker
      const admitted = admit(ctx, "j")
      let nextMarkAt = 0
      for (let tick = 0; tick < 38; tick += 1) {
        while (churn !== undefined && manual.clock.now() >= nextMarkAt) {
          churn.markReplayStart()
          nextMarkAt += 600
        }
        await pollTick(manual)
      }
      expect(observed.ran, "the admission still waits while the marks keep the registry churning").toBe(false)
      for (let tick = 0; tick < 2; tick += 1) {
        while (churn !== undefined && manual.clock.now() >= nextMarkAt) {
          churn.markReplayStart()
          nextMarkAt += 600
        }
        await pollTick(manual)
      }
      await admitted
      warned.restore()
      expect(observed.ran, "the admission proceeded at the bound without rejecting").toBe(true)
      const bound = warned.lines.find((line) => line.includes("first-session model gate: the configured default model"))
      expect(bound, "one loud bound line names the configured model").toBeDefined()
      expect(bound, "the loud line names the 10000ms bound").toContain("10000ms")
      expect(bound, "the loud line names the last replay age").toContain("lastReplayAgo=")
      expect(bound, "the loud line names the quiet age").toContain("quiet=")
    } finally {
      warned.restore()
      await runtime.stop()
    }
  })

  test("#given a provider.updated event observed 500 ms ago and no config hook run #when polled #then the admission keeps waiting", async () => {
    const manual = createManualClock()
    const observed = freshObservation()
    const { ctx, runtime } = await bootServedDefault(observed, manual)
    try {
      await ctx.session.create({ id: "ses_model_k" })
      ctx.__pushEvent({ type: "provider.updated" })
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      const admitted = admit(ctx, "k")
      await pollTick(manual)
      expect(observed.ran, "the admission still waits 250 ms after the registry event").toBe(false)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits 500 ms after the registry event").toBe(false)
      for (let tick = 0; tick < 60 && !observed.ran; tick += 1) await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded once the event aged past the quiet window").toBe(true)
    } finally {
      await runtime.stop()
    }
  })
})
