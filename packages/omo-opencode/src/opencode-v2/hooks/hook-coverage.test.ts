import { describe, expect, it } from "bun:test"

import { createHooks } from "../../create-hooks"
import { createPluginInterface } from "../../plugin-interface"
import { createFakeV2Context } from "../parity/fake-v2-context"
import { V2_LIMITS } from "../parity/v2-limits"
import { startV2Runtime } from "../runtime/start-v2-runtime"
import { resetV2ProcessStateForTesting } from "../runtime/v2-runtime-deps"
import { resetV2HookMarkersForTesting } from "../runtime/hook-markers"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import {
  createHookInvocationRecorder,
  coverageLimitIds,
  spyCreatedHooks,
  V2_HOOK_COVERAGE_LEDGER,
} from "./hook-coverage"
import { resetCompactionAdaptationStateForTesting } from "./adapt-compaction-hooks"
import { resetIdleContinuationStateForTesting } from "./adapt-idle-continuation"
import {
  createCoverageSideEffects,
  fireWave4Triggers,
  flushAsync,
  landedCoverageKeys,
  pinOpenCodeVersionAbsent,
  waitUntilLandedCoverage,
  type CoverageSideEffects,
} from "./hook-coverage-triggers"

// Hook reachability ledger test (plan task 19). The real engine boots over
// the hermetic ctx with every composed hook record wrapped in an invocation
// spy installed through the createHooks dep, the wave-2 adapter trigger set
// plus the wave-4 surfaces (tool execution, context call, prompt admission,
// config-gated flags) fire, and every ledger key marked reachable with
// coverageWave at or below the landed wave count must have been invoked. The
// assertion tightens automatically as the wave gate bumps LANDED_WAVES
// without changing this test.

describe("V2_HOOK_COVERAGE_LEDGER", () => {
  it("#given the ledger entries #when checked statically #then keys are unique, reachable entries carry a coverage wave and unreachable entries cite a seeded limit", () => {
    // given
    const keys = V2_HOOK_COVERAGE_LEDGER.map((entry) => entry.key)

    // then
    expect(new Set(keys).size, "ledger keys are unique").toBe(keys.length)
    const limitIds = coverageLimitIds()
    for (const entry of V2_HOOK_COVERAGE_LEDGER) {
      if (entry.status === "reachable") {
        expect(typeof entry.coverageWave, `${entry.key} needs a coverage wave`).toBe("number")
      } else {
        expect(entry.limitId !== undefined, `${entry.key} needs a limit id`).toBe(true)
        expect(limitIds.has(entry.limitId ?? ""), `${entry.key} cites an unseeded limit ${entry.limitId}`).toBe(true)
        expect(
          V2_LIMITS.find((limit) => limit.id === entry.limitId)?.is.includes("IS-13"),
          `${entry.key} cites ${entry.limitId} outside the ledger IS`,
        ).toBe(true)
      }
    }
  })

  it("#given the real engine over the hermetic ctx #when the landed-wave trigger set fires #then every reachable key of a landed wave has been invoked", async () => {
    // given
    resetV2ProcessStateForTesting()
    resetV2HookMarkersForTesting()
    resetCompactionAdaptationStateForTesting()
    resetIdleContinuationStateForTesting()
    releaseAllPromptAsyncReservationsForTesting()
    const restoreVersion = pinOpenCodeVersionAbsent()
    const ctx = createFakeV2Context()
    const recorder = createHookInvocationRecorder()
    let spiedKeys: readonly string[] = []
    const coverage: CoverageSideEffects = createCoverageSideEffects()
    const runtime = await startV2Runtime(ctx, {
      engineDeps: {
        createHooks: (args) => {
          const hooks = spyCreatedHooks(createHooks(args), recorder)
          spiedKeys = ["config", ...Object.keys(hooks).filter((key) => key !== "disposeHooks")].sort()
          return hooks
        },
        createPluginInterface: (args) => {
          const pluginInterface = createPluginInterface(args)
          const pipelineConfig = pluginInterface.config
          return {
            ...pluginInterface,
            config: async (config: Parameters<NonNullable<typeof pipelineConfig>>[0]) => {
              recorder.record("config")
              await pipelineConfig(config)
            },
          }
        },
        // the coverage runtime must not probe the real tmux binary from the
        // test process; the interactiveBashSession hook record still composes
        // because the config carries tmux.enabled
        startTmuxCheck: () => {},
      },
      sideEffects: coverage.sideEffects,
    })
    try {
      await ctx.session.create({ id: "ses_coverage" })
      await flushAsync()
      ctx.__pushEvent({ type: "session.created", created: 1, data: { sessionID: "ses_coverage", title: "t" } })

      // when: the wave-2 adapter trigger set, in stream order; the event
      // loops consume each subscriber queue FIFO, so no wall-clock waits
      ctx.__pushEvent({ type: "session.compaction.started", created: 2, data: { sessionID: "ses_coverage" } })
      ctx.__pushEvent({
        type: "session.compaction.ended",
        created: 3,
        data: { sessionID: "ses_coverage", summary: "the finished summary" },
      })
      ctx.__pushEvent({
        type: "session.status",
        created: 4,
        data: { sessionID: "ses_coverage", status: { type: "idle" } },
      })
      await ctx.__fire("session", "experimental.idle", { sessionID: "ses_coverage", background: [] })

      // the wave-4 surfaces: guarded bash call, completed read call, the
      // recorded request payload through the context transforms and a real
      // prompt admission through the prompt hook
      await fireWave4Triggers(ctx, "ses_coverage")
      await ctx.session.prompt({ sessionID: "ses_coverage", text: "wave-4 coverage prompt" })
      await waitUntilLandedCoverage(recorder, 4000)

      // then
      const ledgerKeys = V2_HOOK_COVERAGE_LEDGER.map((entry) => entry.key).sort()
      expect(ledgerKeys, "the ledger must cover exactly the composed hook records").toEqual(spiedKeys)
      const missed = landedCoverageKeys().filter((key) => !recorder.invoked(key))
      expect(missed, `landed-wave coverage misses: ${missed.join(",")}`).toEqual([])
    } finally {
      await runtime.stop()
      restoreVersion()
      coverage.dispose()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })
})
