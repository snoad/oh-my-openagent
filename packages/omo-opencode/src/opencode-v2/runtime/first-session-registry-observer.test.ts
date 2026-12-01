import { beforeEach, describe, expect, test } from "bun:test"

import { createFakeV2Context } from "../parity/fake-v2-context"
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
import {
  createFirstSessionRegistryObserver,
  registryPackageLabel,
  registryPairLabel,
} from "./first-session-registry-observer"
import type { FirstSessionGate } from "./first-session-gate"
import type { FirstSessionModelGate } from "./first-session-model-gate"
import { resetV2ProcessStateForTesting } from "./v2-runtime-deps"

// The registry timeline observer (round-6 instrumentation): a read-only
// event subscriber that logs one line per observed provider or model
// registry change while the first-session gate's post-setup churn window is
// open, so the CI parity log shows the registry state at the runner's
// resolve instant. The observer registers NO transforms and takes the
// configured pair from the value the model gate already read.

const REGISTRY_LINE = "first-session registry: +"

function stubGate(input: { readonly withinChurnWindow: () => boolean }): FirstSessionGate {
  return {
    admission: async () => {},
    setupComplete: () => {},
    setupFailed: () => {},
    dispose: () => {},
    withinChurnWindow: input.withinChurnWindow,
    completedAtMs: () => 1000,
  }
}

function stubModelGate(configured: { providerID: string; modelID: string } | undefined): FirstSessionModelGate {
  return {
    awaitReady: async () => {},
    lastConfiguredRead: () => configured,
  }
}

async function drainOnce(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

function releaseLines(lines: readonly string[]): readonly string[] {
  return lines.filter((line) => line.includes(REGISTRY_LINE))
}

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

describe("first-session registry observer", () => {
  test("#given an open churn window and a configured pair #when provider and model events arrive #then one line per event with the read-only state", async () => {
    const ctx = createFakeV2Context()
    await configureDefaultModel(ctx, "openai", "gpt-fake")
    await materializeModel(ctx, "openai", "gpt-fake")
    await materializeModel(ctx, "opencode", "big-pickle")
    await landProviderPackage(ctx, "opencode", "aisdk:opencode")
    const warned = captureConsoleWarn()
    const observer = createFirstSessionRegistryObserver({
      clock: createManualClock(1500).clock,
      ctx,
      gate: stubGate({ withinChurnWindow: () => true }),
      modelGate: stubModelGate({ providerID: "openai", modelID: "gpt-fake" }),
    })
    try {
      ctx.__pushEvent({ type: "model.updated" })
      await drainOnce()
      ctx.__pushEvent({ type: "provider.updated" })
      await drainOnce()
      const lines = releaseLines(warned.lines)
      expect(lines, "one timeline line per observed registry change").toHaveLength(2)
      expect(lines[0], "the line names the ms since setup complete").toContain("+500ms")
      expect(lines[0], "the line names the configured pair").toContain("configured=openai/gpt-fake")
      expect(lines[0], "the line names the configured model present").toContain("present=true")
      expect(lines[0], "the line names the configured model enabled").toContain("enabled=true")
      expect(lines[0], "the line names the unpackaged model entry").toContain("modelPackage=none")
      expect(lines[0], "the line names the unpackaged provider record").toContain("providerPackage=none")
      expect(lines[0], "the line names the served packaged fallback").toContain("servedDefault=opencode/big-pickle")
      expect(lines[0], "the line names the served package").toContain("servedPackage=aisdk:opencode")
    } finally {
      warned.restore()
      await observer.subscription.stop()
    }
  })

  test("#given a closed churn window #when registry events arrive #then no line at all", async () => {
    const ctx = createFakeV2Context()
    const warned = captureConsoleWarn()
    const observer = createFirstSessionRegistryObserver({
      clock: createManualClock(20000).clock,
      ctx,
      gate: stubGate({ withinChurnWindow: () => false }),
      modelGate: stubModelGate({ providerID: "openai", modelID: "gpt-fake" }),
    })
    try {
      ctx.__pushEvent({ type: "model.updated" })
      await drainOnce()
      ctx.__pushEvent({ type: "provider.updated" })
      await drainOnce()
      expect(releaseLines(warned.lines), "no timeline line outside the churn window").toHaveLength(0)
    } finally {
      warned.restore()
      await observer.subscription.stop()
    }
  })

  test("#given more registry changes than the volume cap #when they arrive inside the window #then at most the cap number of lines", async () => {
    const ctx = createFakeV2Context()
    const warned = captureConsoleWarn()
    const observer = createFirstSessionRegistryObserver({
      clock: createManualClock(1500).clock,
      ctx,
      gate: stubGate({ withinChurnWindow: () => true }),
      modelGate: stubModelGate(undefined),
    })
    try {
      for (let push = 0; push < 65; push += 1) {
        ctx.__pushEvent({ type: push % 2 === 0 ? "model.updated" : "provider.updated" })
        await drainOnce()
      }
      expect(releaseLines(warned.lines), "the volume cap bounds the timeline lines").toHaveLength(60)
    } finally {
      warned.restore()
      await observer.subscription.stop()
    }
  })

  test("#given the configured pair never read by the gate #when a registry event arrives #then the line reports none and the served answer still shows", async () => {
    const ctx = createFakeV2Context()
    await materializeModel(ctx, "opencode", "big-pickle")
    await landProviderPackage(ctx, "opencode", "aisdk:opencode")
    const warned = captureConsoleWarn()
    const observer = createFirstSessionRegistryObserver({
      clock: createManualClock(300).clock,
      ctx,
      gate: stubGate({ withinChurnWindow: () => true }),
      modelGate: stubModelGate(undefined),
    })
    try {
      ctx.__pushEvent({ type: "provider.updated" })
      await drainOnce()
      const lines = releaseLines(warned.lines)
      expect(lines, "one timeline line").toHaveLength(1)
      expect(lines[0], "the line reports no configured pair before the gate read").toContain("configured=none")
      expect(lines[0], "the line reports the configured model absent").toContain("present=false")
      expect(lines[0], "the line reports the enabled answer as na").toContain("enabled=na")
      expect(lines[0], "the line still names the served default").toContain("servedDefault=opencode/big-pickle")
    } finally {
      warned.restore()
      await observer.subscription.stop()
    }
  })

  test("#given a real engine boot with a waiting admission #when registry events overlap the wait #then the configured pair comes from the gate's own read and nothing logs after the window", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const warned = captureConsoleWarn()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await materializeModel(ctx, "openai", "gpt-fake")
      await materializeModel(ctx, "opencode", "big-pickle")
      await landProviderPackage(ctx, "opencode", "aisdk:opencode")
      await ctx.session.create({ id: "ses_model_obs_a" })
      const admitted = admit(ctx, "obs_a")
      await pollTick(manual)
      await pollTick(manual)
      ctx.__pushEvent({ type: "model.updated" })
      await drainOnce()
      const during = releaseLines(warned.lines)
      expect(during, "the overlapping change logs one timeline line").toHaveLength(1)
      expect(during[0], "the line carries the pair the gate itself read").toContain("configured=openai/gpt-fake")
      manual.advance(15_000)
      await admitted
      ctx.__pushEvent({ type: "provider.updated" })
      await drainOnce()
      expect(releaseLines(warned.lines), "nothing logs after the churn window").toHaveLength(1)
    } finally {
      warned.restore()
      await runtime.stop()
    }
  })

  test("#then the pair and package labels format none on missing values", () => {
    expect(registryPairLabel(undefined)).toBe("none")
    expect(registryPairLabel({ providerID: "openai", modelID: "gpt-fake" })).toBe("openai/gpt-fake")
    expect(registryPackageLabel(undefined)).toBe("none")
    expect(registryPackageLabel("")).toBe("none")
    expect(registryPackageLabel("aisdk:openai")).toBe("aisdk:openai")
  })
})
