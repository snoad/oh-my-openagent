import { describe, expect, test } from "bun:test"

import { createFakeV2Context } from "../parity/fake-v2-context"
import { V2_LIMITS } from "../parity/v2-limits"
import { recordSessionModelOverride, resetSessionModelOverridesForTesting } from "./model-override-store"
import { registerModelResolveAdapter, type V2ModelResolveEvent } from "./adapt-model-resolve"
import { registerPromptHookAdapter } from "./adapt-prompt-hook"
import type { FirstSessionGate } from "../runtime/first-session-gate"
import type { FirstSessionModelGate } from "../runtime/first-session-model-gate"
import {
  configureDefaultModel,
  landProviderPackage,
  materializeModel,
} from "../runtime/first-session-model-gate-probes"

const SESSION = "ses_model_resolve"

function resolveEvent(input: {
  readonly providerID: string
  readonly modelID: string
  readonly kind?: string
  readonly agent?: string
}): V2ModelResolveEvent {
  return {
    sessionID: SESSION,
    kind: input.kind,
    agent: input.agent,
    model: { id: input.modelID, providerID: input.providerID },
  }
}

function stubGate(withinChurnWindow: () => boolean): FirstSessionGate {
  return {
    admission: async () => {},
    setupComplete: () => {},
    setupFailed: () => {},
    dispose: () => {},
    withinChurnWindow,
    completedAtMs: () => 1000,
  }
}

function stubModelGate(configured: { providerID: string; modelID: string } | undefined): FirstSessionModelGate {
  return {
    awaitReady: async () => {},
    lastConfiguredRead: () => configured,
  }
}

function createHarness(input?: {
  readonly gate?: {
    readonly withinChurnWindow: () => boolean
    readonly configured?: { providerID: string; modelID: string } | undefined
  }
}): ReturnType<typeof createFakeV2Context> {
  const ctx = createFakeV2Context()
  const runtime: Parameters<typeof registerModelResolveAdapter>[0]["runtime"] = {
    directory: ctx.location.directory,
    engine: {},
    tracker: { releasedDeps: new Set(), sharedHandles: [] },
    abort: new AbortController(),
    stop: async () => {},
    stopped: false,
  }
  if (input?.gate !== undefined) {
    runtime.firstSessionGate = stubGate(input.gate.withinChurnWindow)
    runtime.firstSessionModelGate = stubModelGate(input.gate.configured)
  }
  registerModelResolveAdapter({ ctx, runtime })
  return ctx
}

describe("adapt-model-resolve #given a recorded same-provider override", () => {
  test("#when the resolve hook fires #then the model id is switched within the provider and the override is consumed", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = createHarness()
    recordSessionModelOverride(SESSION, { providerID: "openai", modelID: "gpt-6-ultrawork" })
    const event = resolveEvent({ providerID: "openai", modelID: "gpt-6" })
    await ctx.__fire("session", "experimental.model.resolve", event)
    expect(event.model.id).toBe("gpt-6-ultrawork")
    expect(event.model.providerID).toBe("openai")
    await ctx.__fire("session", "experimental.model.resolve", resolveEvent({ providerID: "openai", modelID: "gpt-6" }))
    expect(event.model.id).toBe("gpt-6-ultrawork")
  })
})

describe("adapt-model-resolve #given a recorded cross-provider override", () => {
  test("#when the resolve hook fires #then the model is untouched and exactly one drop line is logged", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = createHarness()
    recordSessionModelOverride(SESSION, { providerID: "anthropic", modelID: "claude-opus-5" })
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    const event = resolveEvent({ providerID: "openai", modelID: "gpt-6" })
    try {
      await ctx.__fire("session", "experimental.model.resolve", event)
    } finally {
      console.warn = originalWarn
    }
    expect(event.model.id).toBe("gpt-6")
    expect(event.model.providerID).toBe("openai")
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("anthropic/claude-opus-5")
    expect(warnings[0]).toContain("LIM-3")
  })
})

describe("adapt-model-resolve #given no recorded override", () => {
  test("#when the resolve hook fires #then the model is untouched", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = createHarness()
    const event = resolveEvent({ providerID: "openai", modelID: "gpt-6" })
    await ctx.__fire("session", "experimental.model.resolve", event)
    expect(event.model.id).toBe("gpt-6")
  })
})

describe("adapt-model-resolve #given the end-to-end prompt flow", () => {
  test("#when chat.message requests a same-provider model and the resolve hook fires #then the override is applied", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = createFakeV2Context()
    await ctx.session.create({ id: SESSION, model: { id: "gpt-6", providerID: "openai" } })
    const runtime = {
      directory: ctx.location.directory,
      engine: {
        "chat.message": async (
          _input: { readonly sessionID: string },
          output: { readonly message: { model: { providerID: string; modelID: string } } },
        ) => {
          output.message.model = { providerID: "openai", modelID: "gpt-6-ultrawork" }
        },
      },
      tracker: { releasedDeps: new Set(), sharedHandles: [] },
      abort: new AbortController(),
      stop: async () => {},
      stopped: false,
    }
    registerPromptHookAdapter({ ctx, runtime })
    registerModelResolveAdapter({ ctx, runtime })
    await ctx.session.prompt({ sessionID: SESSION, text: "run it" })
    const event = resolveEvent({ providerID: "openai", modelID: "gpt-6" })
    await ctx.__fire("session", "experimental.model.resolve", event)
    expect(event.model.id).toBe("gpt-6-ultrawork")
  })
})

describe("adapt-model-resolve #given the limits ledger", () => {
  test("#then LIM-3 is confirmed with the resolve hook evidence and a graceful check", () => {
    const lim3 = V2_LIMITS.find((limit) => limit.id === "LIM-3")
    expect(lim3?.status).toBe("confirmed")
    expect(lim3?.apiEvidence).toContain("promise/session.d.ts#")
    expect(lim3?.gracefulCheck).toBeInstanceOf(Function)
  })
})

describe("adapt-model-resolve #given an open churn window and a gate-read configured pair", () => {
  test("#when the resolve hook fires #then exactly one resolve line names kind, agent, selected, configured, served and present", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = createHarness({
      gate: { withinChurnWindow: () => true, configured: { providerID: "openai", modelID: "gpt-fake" } },
    })
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    try {
      await ctx.__fire("session", "experimental.model.resolve", {
        ...resolveEvent({ providerID: "openai", modelID: "gpt-6" }),
        kind: "primary",
        agent: "atlas",
      })
    } finally {
      console.warn = originalWarn
    }
    const lines = warnings.filter((line) => line.includes("model resolve: kind="))
    expect(lines, "exactly one resolve line for the resolve instant").toHaveLength(1)
    expect(lines[0], "the line names the request kind").toContain("kind=primary")
    expect(lines[0], "the line names the agent").toContain("agent=atlas")
    expect(lines[0], "the line names the selected model").toContain("selected=openai/gpt-6")
    expect(lines[0], "the line names the configured pair").toContain("configured=openai/gpt-fake")
    expect(lines[0], "the line names the absent served default on the bare fake").toContain("servedDefault=none")
    expect(lines[0], "the line names the absent served package").toContain("servedPackage=none")
    expect(lines[0], "the line names the configured model absent from the empty registry").toContain("present=false")
  })
})

describe("adapt-model-resolve #given a closed churn window", () => {
  test("#when the resolve hook fires #then no resolve line and no override behavior change", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = createHarness({ gate: { withinChurnWindow: () => false } })
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    try {
      await ctx.__fire("session", "experimental.model.resolve", {
        ...resolveEvent({ providerID: "openai", modelID: "gpt-6" }),
        kind: "title",
        agent: "oracle",
      })
    } finally {
      console.warn = originalWarn
    }
    expect(
      warnings.filter((line) => line.includes("model resolve: kind=")),
      "no line outside the window",
    ).toHaveLength(0)
  })
})

describe("adapt-model-resolve #given a resolve event without kind and agent", () => {
  test("#when the resolve hook fires inside the window #then the line reports na for the missing fields", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = createHarness({ gate: { withinChurnWindow: () => true, configured: undefined } })
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    try {
      await ctx.__fire(
        "session",
        "experimental.model.resolve",
        resolveEvent({ providerID: "openai", modelID: "gpt-6" }),
      )
    } finally {
      console.warn = originalWarn
    }
    const lines = warnings.filter((line) => line.includes("model resolve: kind="))
    expect(lines, "exactly one resolve line").toHaveLength(1)
    expect(lines[0], "the line reports the missing kind as na").toContain("kind=na")
    expect(lines[0], "the line reports the missing agent as na").toContain("agent=na")
    expect(lines[0], "the line reports the never-read configured pair as none").toContain("configured=none")
  })
})

// The loud overlap line (the round-7 residual): when the host selects another
// model while the configured default is served with a package and present in
// the registry, a host registry replay overlapped the resolution and the
// fallback took the first packaged text model. Log only; the result is
// unchanged.

async function captureResolveWarnings(
  ctx: ReturnType<typeof createFakeV2Context>,
  event: V2ModelResolveEvent,
): Promise<string[]> {
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...values: unknown[]) => {
    warnings.push(values.map((value) => String(value)).join(" "))
  }
  try {
    await ctx.__fire("session", "experimental.model.resolve", event)
  } finally {
    console.warn = originalWarn
  }
  return warnings
}

async function bootServedConfiguredDefault(
  configured: { providerID: string; modelID: string } | undefined,
): Promise<ReturnType<typeof createFakeV2Context>> {
  const ctx = createFakeV2Context()
  if (configured === undefined) return ctx
  await configureDefaultModel(ctx, configured.providerID, configured.modelID)
  await materializeModel(ctx, configured.providerID, configured.modelID)
  await landProviderPackage(ctx, configured.providerID, "aisdk:openai")
  return ctx
}

describe("adapt-model-resolve #given the configured default served with a package and a foreign selected model", () => {
  test("#when the resolve hook fires inside the window #then exactly one loud line names the replay overlap", async () => {
    resetSessionModelOverridesForTesting()
    const configured = { providerID: "openai", modelID: "gpt-fake" }
    const ctx = await bootServedConfiguredDefault(configured)
    const runtime: Parameters<typeof registerModelResolveAdapter>[0]["runtime"] = {
      directory: ctx.location.directory,
      engine: {},
      tracker: { releasedDeps: new Set(), sharedHandles: [] },
      abort: new AbortController(),
      stop: async () => {},
      stopped: false,
    }
    runtime.firstSessionGate = stubGate(() => true)
    runtime.firstSessionModelGate = stubModelGate(configured)
    registerModelResolveAdapter({ ctx, runtime })
    const warnings = await captureResolveWarnings(
      ctx,
      resolveEvent({ providerID: "openai", modelID: "gpt-6", kind: "primary", agent: "sisyphus" }),
    )
    const loud = warnings.filter((line) => line.includes("a host registry replay overlapped the resolution"))
    expect(loud, "exactly one loud overlap line").toHaveLength(1)
    expect(loud[0], "the loud line names the selected model").toContain("the host selected openai/gpt-6")
    expect(loud[0], "the loud line names the served configured default").toContain(
      "the configured default openai/gpt-fake is served with a package",
    )
    const resolveLines = warnings.filter((line) => line.includes("model resolve: kind="))
    expect(resolveLines, "the regular resolve line still runs").toHaveLength(1)
  })
})

describe("adapt-model-resolve #given the host selected the configured default itself", () => {
  test("#when the resolve hook fires inside the window #then no loud overlap line", async () => {
    resetSessionModelOverridesForTesting()
    const configured = { providerID: "openai", modelID: "gpt-fake" }
    const ctx = await bootServedConfiguredDefault(configured)
    const runtime: Parameters<typeof registerModelResolveAdapter>[0]["runtime"] = {
      directory: ctx.location.directory,
      engine: {},
      tracker: { releasedDeps: new Set(), sharedHandles: [] },
      abort: new AbortController(),
      stop: async () => {},
      stopped: false,
    }
    runtime.firstSessionGate = stubGate(() => true)
    runtime.firstSessionModelGate = stubModelGate(configured)
    registerModelResolveAdapter({ ctx, runtime })
    const warnings = await captureResolveWarnings(
      ctx,
      resolveEvent({ providerID: "openai", modelID: "gpt-fake", kind: "primary", agent: "sisyphus" }),
    )
    expect(
      warnings.filter((line) => line.includes("a host registry replay overlapped the resolution")),
      "no overlap line when the selected model is the configured default",
    ).toHaveLength(0)
  })
})

describe("adapt-model-resolve #given nothing configured", () => {
  test("#when the resolve hook fires inside the window #then no loud overlap line", async () => {
    resetSessionModelOverridesForTesting()
    const ctx = await bootServedConfiguredDefault(undefined)
    const runtime: Parameters<typeof registerModelResolveAdapter>[0]["runtime"] = {
      directory: ctx.location.directory,
      engine: {},
      tracker: { releasedDeps: new Set(), sharedHandles: [] },
      abort: new AbortController(),
      stop: async () => {},
      stopped: false,
    }
    runtime.firstSessionGate = stubGate(() => true)
    runtime.firstSessionModelGate = stubModelGate(undefined)
    registerModelResolveAdapter({ ctx, runtime })
    const warnings = await captureResolveWarnings(
      ctx,
      resolveEvent({ providerID: "openai", modelID: "gpt-6", kind: "primary", agent: "sisyphus" }),
    )
    expect(
      warnings.filter((line) => line.includes("a host registry replay overlapped the resolution")),
      "no overlap line when nothing is configured",
    ).toHaveLength(0)
  })
})
