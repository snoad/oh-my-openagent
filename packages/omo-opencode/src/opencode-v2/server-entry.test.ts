import { beforeEach, describe, expect, test } from "bun:test"

import type { OhMyOpenCodeConfig } from "../config"
import { validatePluginConfig } from "../config/validate"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { createFakeV2Context } from "./parity/fake-v2-context"
import { captureConsoleLines } from "./parity/fake-v2-engine"
import { createFakeV2SideEffects } from "./parity/fake-v2-side-effects"
import { activeV2Runtimes, resetV2ProcessStateForTesting } from "./runtime/v2-runtime-deps"
import { startV2EngineWithRetry } from "./server-entry"

// The host holds every request pipeline of a location while the plugin's
// setup runs and releases the hold the moment setup settles - success or
// failure, without a failure log line. These tests pin the retry boundary
// that keeps a transient boot failure inside the held window (the real
// engine boots over the hermetic fake ctx on every attempt, matching the
// live boot path), and the bound that a persistently failing boot still
// surfaces as a rejected setup instead of retrying forever.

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

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

describe("startV2EngineWithRetry", () => {
  test("#given a config chain that fails on the first call #when the engine start retries #then the second attempt boots the real engine and the registrations hold at return", async () => {
    // given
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
      expect(message).toBe("pr6 transient config chain failure")
      expect(calls.count).toBe(3)
      const retryLines = captured.lines.filter((line) => line.includes("engine start failed, retrying"))
      expect(retryLines.length).toBe(2)
      expect(activeV2Runtimes.size).toBe(0)
    } finally {
      captured.restore()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })
})
