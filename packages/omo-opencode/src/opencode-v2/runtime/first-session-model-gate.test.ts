import { beforeEach, describe, expect, test } from "bun:test"

import type { FakeRegistration } from "../parity/fake-v2-registry"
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

// The editor view the readiness answer reads: the configured default, its
// enabled + own-package state and the provider record's package, the same
// editor facts the gate's poll observes.
async function readConfiguredDefault(ctx: ReturnType<typeof fakeContext>): Promise<{
  configured: { providerID: string; modelID: string } | undefined
  enabled: boolean | undefined
  modelPackage: string | undefined
  recordPackage: string | undefined
}> {
  let configured: { providerID: string; modelID: string } | undefined
  let enabled: boolean | undefined
  let modelPackage: string | undefined
  let recordPackage: string | undefined
  // The probe read releases its registration (the fake keeps a captured
  // transform until dispose), so only the code under test can leave one behind.
  let registration: FakeRegistration | undefined
  try {
    registration = await ctx.model.transform((editor) => {
      configured = editor.default.get()
      if (configured === undefined) return
      const model = editor.get(configured.providerID, configured.modelID)
      enabled = model === undefined ? undefined : model.enabled === true
      modelPackage = typeof model?.package === "string" && model.package.length > 0 ? model.package : undefined
      const pkg = editor.provider.get(configured.providerID)?.provider?.package
      recordPackage = typeof pkg === "string" && pkg.length > 0 ? pkg : undefined
    })
  } finally {
    await registration?.dispose()
  }
  return { configured, enabled, modelPackage, recordPackage }
}

// The CI first-session race, third variant (parity run 46504676623 on head
// 9d0a4c2d82: scenario A again opencode/big-pickle, the session record
// carries model null): the host runner picks the session model, else the
// agent model, else resolver.fallback(), and that fallback returns
// models.default() only when hasPackage holds, so the configured default
// openai/gpt-fake - present and ENABLED in the registry on a cold host,
// because models.default() never looks at package - still loses to
// opencode/big-pickle while no package resolves for it. The served package
// is the materialized package: package: model.package ??
// provider?.package (core/src/model.ts:212), and the provider record only
// exists after the models.dev transform. These tests drive the real engine
// over the hermetic fake ctx and pin the readiness rule of
// ModelResolver.fallback at the editor level: nothing configured returns at
// once, otherwise the admission waits until the configured pair is enabled
// AND packaged (the model's own package, else the provider record's), and
// the bounded expiry names configured, observed and bound without ever
// rejecting.

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

describe("first-session model gate", () => {
  test("#given no configured default model #when the first admission runs #then the check does not delay it", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await ctx.session.create({ id: "ses_model_a" })
      await admit(ctx, "a")
      expect(observed.ran, "the pipeline ran without waiting on any model").toBe(true)
      expect(observed.configuredAtRun, "no default was configured at pipeline run").toBeUndefined()
    } finally {
      await runtime.stop()
    }
  })

  test("#given the configured default present and enabled without a package #when the catalog lands two poll ticks later #then the admission waits for the packaged default", async () => {
    // The CI case: the config-defined model is in the registry and enabled,
    // but no package resolves for it until the models.dev provider record
    // exists; ModelResolver.fallback would still fall to the first packaged
    // text model.
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await materializeModel(ctx, "openai", "gpt-fake")
      const before = await readConfiguredDefault(ctx)
      expect(before.enabled, "the fake registry holds the default enabled").toBe(true)
      expect(before.modelPackage, "the fake registry holds no model package").toBeUndefined()
      expect(before.recordPackage, "the provider record carries no package yet").toBeUndefined()
      await ctx.session.create({ id: "ses_model_g" })
      const admitted = admit(ctx, "g")
      await pollTick(manual)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits while no package resolves").toBe(false)
      await landProviderPackage(ctx, "openai", "aisdk:openai")
      await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded once the package landed").toBe(true)
      expect(observed.servedAtRun?.modelID, "the host served the configured default at pipeline run").toBe("gpt-fake")
      expect(observed.servedAtRun?.package, "the served model carried the landed package").toBe("aisdk:openai")
    } finally {
      await runtime.stop()
    }
  })

  test("#given a configured default absent from the registry #when it materializes with its catalog package three poll ticks later #then the first admission waits and the tool path is unchanged", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await ctx.session.create({ id: "ses_model_b" })
      const admitted = admit(ctx, "b")
      await pollTick(manual)
      await pollTick(manual)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits while the default is absent").toBe(false)
      await materializeModel(ctx, "openai", "gpt-fake")
      await landProviderPackage(ctx, "openai", "aisdk:openai")
      await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded after materialization").toBe(true)
      expect(observed.configuredAtRun, "the configured default was set at pipeline run").toEqual({
        providerID: "openai",
        modelID: "gpt-fake",
      })
      expect(observed.servedAtRun, "the host served the packaged default at pipeline run").toEqual({
        providerID: "openai",
        modelID: "gpt-fake",
        package: "aisdk:openai",
      })
      expect(observed.toolsAtRun, "the tool registry is intact at pipeline run").toContain("task")
    } finally {
      await runtime.stop()
    }
  })

  test("#given the configured default enabled but never packaged #when the bound elapses #then the admission proceeds at the bound with the loud line and nothing rejects", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const warned = captureConsoleWarn()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await materializeModel(ctx, "openai", "gpt-fake")
      await ctx.session.create({ id: "ses_model_c" })
      const admitted = admit(ctx, "c")
      for (let tick = 0; tick < 39; tick += 1) await pollTick(manual)
      expect(observed.ran, "the admission still waits before the bound").toBe(false)
      await pollTick(manual)
      await admitted
      warned.restore()
      expect(observed.ran, "the admission proceeded at the bound").toBe(true)
      const expiry = warned.lines.find((line) => line.includes("openai/gpt-fake"))
      expect(expiry, "one loud line names the configured model and the bound").toBeDefined()
      expect(expiry, "the loud line names the observed enabled state").toContain("enabled=true")
      expect(expiry, "the loud line names the missing package").toContain("package=none")
      expect(expiry, "the loud line names the 10000ms bound").toContain("10000ms")
    } finally {
      warned.restore()
      await runtime.stop()
    }
  })

  test("#given the default present with a catalog package but disabled #when it is enabled later #then the admission waits until the enable", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await materializeModel(ctx, "openai", "gpt-fake", false)
      await landProviderPackage(ctx, "openai", "aisdk:openai")
      await ctx.session.create({ id: "ses_model_d" })
      const admitted = admit(ctx, "d")
      await pollTick(manual)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits while the default is disabled").toBe(false)
      await ctx.model.transform((editor) => {
        editor.update("openai", "gpt-fake", (model) => {
          model.enabled = true
        })
      })
      await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded after the enable").toBe(true)
      expect(observed.servedAtRun, "the host served the enabled packaged default at pipeline run").toEqual({
        providerID: "openai",
        modelID: "gpt-fake",
        package: "aisdk:openai",
      })
    } finally {
      await runtime.stop()
    }
  })

  test("#given an admission that waits through poll ticks #when it settles #then no model transform registered by the gate stays captured", async () => {
    // The host keeps every transform captured and re-runs it on every rebuild
    // until dispose, and the registration wave leaves its own captured model
    // transforms behind, so the observable is the delta across the admission:
    // the gate must add and dispose, leaving no capture of its own.
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await configureDefaultModel(ctx, "openai", "gpt-fake")
      await ctx.session.create({ id: "ses_model_e" })
      const baseline = ctx.__transformCount("model")
      const admitted = admit(ctx, "e")
      await pollTick(manual)
      await pollTick(manual)
      await pollTick(manual)
      expect(observed.ran, "the admission still waits while the default is absent").toBe(false)
      await materializeModel(ctx, "openai", "gpt-fake")
      await landProviderPackage(ctx, "openai", "aisdk:openai")
      await pollTick(manual)
      await admitted
      expect(observed.ran, "the admission proceeded after materialization").toBe(true)
      expect(ctx.__transformCount("model"), "the waiting admission leaves no captured model transform").toBe(baseline)
    } finally {
      await runtime.stop()
    }
  })

  test("#given no configured default model #when the first admission returns immediately #then the gate leaves no captured model transform", async () => {
    const ctx = fakeContext()
    const manual = createManualClock()
    const observed = freshObservation()
    const runtime = await bootedRuntime(ctx, manual.clock, realEngineWithPipelineProbe(ctx, observed))
    try {
      await ctx.session.create({ id: "ses_model_f" })
      const baseline = ctx.__transformCount("model")
      await admit(ctx, "f")
      expect(observed.ran, "the pipeline ran without waiting on any model").toBe(true)
      expect(ctx.__transformCount("model"), "the immediate admission leaves no captured model transform").toBe(baseline)
    } finally {
      await runtime.stop()
    }
  })
})
