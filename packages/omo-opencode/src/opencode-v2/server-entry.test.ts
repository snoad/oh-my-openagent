import { beforeEach, describe, expect, test } from "bun:test"

import type { OhMyOpenCodeConfig } from "../config"
import { validatePluginConfig } from "../config/validate"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { createFakeV2Context } from "./parity/fake-v2-context"
import { captureConsoleLines } from "./parity/fake-v2-engine"
import { createFakeV2SideEffects } from "./parity/fake-v2-side-effects"
import { type V2EngineServer } from "./runtime/start-v2-runtime"
import { activeV2Runtimes, resetV2ProcessStateForTesting } from "./runtime/v2-runtime-deps"
import { createPluginModule } from "../testing/create-plugin-module"
import { startV2EngineWithRetry } from "./server-entry"

// The host holds every request pipeline of a location while the plugin's
// setup runs and releases the hold the moment setup settles - success or
// failure, without a failure log line. These tests pin the retry boundary
// that keeps a transient engine-start failure inside the held window (the
// real engine boots over the hermetic fake ctx on every attempt, matching
// the live boot path), and the bound that an adapter-phase failure never
// retries: its ctx-side registrations cannot be cleaned, so the failure
// propagates after the attempt is disposed and the host records the failed
// activation.

type ConfigChain = typeof validatePluginConfig

let bootCounter = 0

function chainCalls(configChain: (calls: { readonly count: number }) => ConfigChain): {
  readonly chain: ConfigChain
  readonly calls: { count: number }
} {
  const calls = { count: 0 }
  return { chain: configChain(calls), calls }
}

function isolatedChain(calls: { readonly count: number }, failOnCall?: number | "always"): ConfigChain {
  return (configDirectory, environment) => {
    calls.count += 1
    if (failOnCall === "always" || calls.count === failOnCall) throw new Error("pr6 transient config chain failure")
    const validation = validatePluginConfig(configDirectory, environment)
    // This override replaces the deps' wrapped chain, so the default
    // disabled_hooks forcing does not apply. comment-checker must stay out
    // of this boot: its hook flips a process-wide module gate that later
    // test files in the same bun process depend on seeing fresh.
    const disabledHooks = new Set(validation.config.disabled_hooks ?? [])
    disabledHooks.add("comment-checker")
    const config: OhMyOpenCodeConfig = {
      ...validation.config,
      disabled_hooks: [...disabledHooks],
    }
    return { ...validation, config }
  }
}

function fakeLocationContext(): ReturnType<typeof createFakeV2Context> {
  bootCounter += 1
  const directory = `/tmp/fake-v2-pr6-${String(bootCounter)}`
  return createFakeV2Context({
    location: { directory, project: { id: `prj_pr6_${String(bootCounter)}`, directory, canonical: directory } },
  })
}

function subscribeCallsOf(ctx: ReturnType<typeof createFakeV2Context>): number {
  return ctx.__calls.filter((call) => call.op === "event.subscribe").length
}

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

describe("startV2EngineWithRetry", () => {
  test("#given a config chain that fails on the first call #when the engine start retries #then the second attempt is the only registration wave", async () => {
    // given: a clean boot first, as the baseline for one registration wave
    const cleanCtx = fakeLocationContext()
    const { chain: cleanChain } = chainCalls((counter) => isolatedChain(counter))
    const cleanRuntime = await startV2EngineWithRetry(cleanCtx, {
      sideEffects: createFakeV2SideEffects(),
      engineDeps: { loadConfigChain: cleanChain },
    })
    const baselineSubscribes = subscribeCallsOf(cleanCtx)
    const baselineSizes = cleanCtx.__registrySizes()
    await cleanRuntime.stop()

    // given: a second ctx whose config chain fails exactly once, so attempt
    // one dies inside the staged init before any adapter registered
    const captured = captureConsoleLines()
    const ctx = fakeLocationContext()
    const { chain, calls } = chainCalls((counter) => isolatedChain(counter, 1))
    let runtime: Awaited<ReturnType<typeof startV2EngineWithRetry>> | undefined
    try {
      // when
      runtime = await startV2EngineWithRetry(ctx, {
        sideEffects: createFakeV2SideEffects(),
        engineDeps: { loadConfigChain: chain },
      })
      const contextFixtureFile = (await Bun.file(
        new URL("./parity/fixtures/host-2.4.1/hook-context-b.json", import.meta.url),
      ).json()) as { context: readonly { sessionID: string }[] }
      const contextFixture = contextFixtureFile.context[1]
      if (contextFixture === undefined) throw new Error("fixture payload 1 missing from hook-context-b.json")
      await ctx.session.create({ id: contextFixture.sessionID })
      await ctx.__fire("session", "context", structuredClone(contextFixture))

      // then
      expect(runtime.directory).toBe(ctx.location.directory)
      expect(activeV2Runtimes.get(ctx.location.directory)?.directory).toBe(ctx.location.directory)
      expect(calls.count).toBe(2)
      const retryLines = captured.lines.filter((line) => line.includes("engine start failed, retrying"))
      expect(retryLines.length).toBe(1)
      expect(retryLines[0]).toContain("250ms")
      const toolIds = (await ctx.tool.list()).map((tool) => tool.id)
      expect(toolIds, "the plugin tools are registered before setup resolves").toContain("task")
      expect(toolIds, "the plugin tools are registered before setup resolves").toContain("session_list")
      expect(activeV2Runtimes.size).toBe(1)
      expect(subscribeCallsOf(ctx), "the retried boot holds exactly the clean boot's event subscriptions").toBe(
        baselineSubscribes,
      )
      expect(ctx.__registrySizes(), "the retried boot holds exactly one registration wave").toEqual(baselineSizes)
      const systemMarkers = captured.lines.filter((line) =>
        line.includes("hook experimental.chat.system.transform fired"),
      )
      expect(systemMarkers.length, "exactly one system transform marker in the request").toBe(1)
    } finally {
      if (runtime !== undefined) await runtime.stop()
      captured.restore()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })

  test("#given a config chain that always fails #when the retry budget is exhausted #then setup rejects after exactly three attempts", async () => {
    // given
    const captured = captureConsoleLines()
    const ctx = fakeLocationContext()
    const { chain, calls } = chainCalls((counter) => isolatedChain(counter, "always"))
    try {
      // when
      let message = ""
      try {
        await startV2EngineWithRetry(ctx, {
          sideEffects: createFakeV2SideEffects(),
          engineDeps: { loadConfigChain: chain },
        })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }

      // then
      expect(message).toContain("pr6 transient config chain failure")
      expect(calls.count).toBe(3)
      const retryLines = captured.lines.filter((line) => line.includes("engine start failed, retrying"))
      expect(retryLines.length).toBe(2)
      expect(activeV2Runtimes.size).toBe(0)
    } finally {
      captured.restore()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })

  test("#given an engine whose config hook throws #when the plan source's initial recompute runs #then the failure propagates without a retry and the attempt is disposed", async () => {
    // given: the boot is clean through every engine-start and hook adapter;
    // the engine's config hook only runs inside the plan source's awaited
    // initial recompute (the plan-source adapter), so the failure lands in
    // the adapter phase, after ctx-side registrations exist
    const captured = captureConsoleLines()
    const ctx = fakeLocationContext()
    let engineDisposes = 0
    try {
      // when
      let message = ""
      try {
        await startV2EngineWithRetry(ctx, {
          sideEffects: createFakeV2SideEffects(),
          engineFactory: (overrides) => {
            const module = createPluginModule(overrides)
            const server = module.server as unknown as V2EngineServer
            return {
              id: module.id,
              server: async (input, options) => {
                const hooks = await server(input, options)
                return {
                  ...hooks,
                  config: () => {
                    throw new Error("pr6 adapter phase failure")
                  },
                  dispose: async () => {
                    engineDisposes += 1
                    await hooks.dispose?.()
                  },
                }
              },
            }
          },
        })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }

      // then
      expect(message).toContain("adapter registration failed")
      expect(message).toContain("pr6 adapter phase failure")
      const retryLines = captured.lines.filter((line) => line.includes("engine start failed, retrying"))
      expect(retryLines.length, "an adapter phase failure never retries").toBe(0)
      expect(activeV2Runtimes.size, "the disposed attempt left no live runtime").toBe(0)
      expect(engineDisposes, "the failed attempt disposed the real engine once").toBe(1)
    } finally {
      captured.restore()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })
})
