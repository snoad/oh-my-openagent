import { beforeEach, describe, expect, test } from "bun:test"

import type { OhMyOpenCodeConfig } from "../../config"
import { validatePluginConfig } from "../../config/validate"
import { releaseAllPromptAsyncReservationsForTesting } from "@oh-my-opencode/utils/prompt-async-gate"
import { createFakeV2Context } from "../parity/fake-v2-context"
import { createFakeV2SideEffects } from "../parity/fake-v2-side-effects"
import { buildModelMirror, buildProviderMirror } from "../registration/provider-model-contributions"
import { startV2Runtime, type V2EngineHooks, type V2EngineServer, type V2RuntimeDeps } from "./start-v2-runtime"
import { resetV2ProcessStateForTesting } from "./v2-runtime-deps"
import { createPluginModule } from "../../testing/create-plugin-module"

// The CI first-session race (dev push parity run 14aa821f, FAIL L-03 L-04
// L-07 L-08 L-16): the host's async tool-registry init wiped the plugin's
// editor registrations right around setup resolution, and the first admitted
// session selected mid-settle - no plugin tools, the model resolved to the
// host fallback (opencode/big-pickle), no system message. These tests drive
// the real engine over the hermetic fake ctx and pin that a first admission
// can never proceed on a wiped registry: the wipe models the host rebuild
// (editor registrations lost), and the assertion reads the registry the same
// way the host's select step does.

type ConfigChain = typeof validatePluginConfig

let bootCounter = 0

function isolatedChain(): ConfigChain {
  return (configDirectory, environment) => {
    const validation = validatePluginConfig(configDirectory, environment)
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
  const directory = `/tmp/fake-v2-pr6-slip-${String(bootCounter)}`
  return createFakeV2Context({
    location: { directory, project: { id: `prj_pr6_slip_${String(bootCounter)}`, directory, canonical: directory } },
  })
}

// Wraps the real engine's chat.message handler so the test can observe the
// tool registry the request pipeline actually saw when it ran.
function realEngineWithChatMessageProbe(
  probe: (chatMessage: V2EngineHooks["chat.message"]) => V2EngineHooks["chat.message"],
): NonNullable<V2RuntimeDeps["engineFactory"]> {
  return (overrides) => {
    const module = createPluginModule(overrides)
    const server = module.server as unknown as V2EngineServer
    return {
      id: module.id,
      server: async (input, options) => {
        const hooks = await server(input, options)
        return { ...hooks, ["chat.message"]: probe(hooks["chat.message"]) }
      },
    }
  }
}

async function wipeToolRegistry(ctx: ReturnType<typeof createFakeV2Context>): Promise<void> {
  await ctx.tool.transform((editor) => {
    for (const item of [...editor.list()]) editor.remove(item.id)
  })
}

function toolIdsOf(ctx: ReturnType<typeof createFakeV2Context>): Promise<string[]> {
  return ctx.tool.list().then((items) => items.map((item) => item.id))
}

beforeEach(() => {
  resetV2ProcessStateForTesting()
})

describe("first-session slip", () => {
  test("#given a post-boot registry wipe #when the first session is admitted #then the admission restores the registrations before its pipeline runs", async () => {
    // given: the real engine booted and the plugin tools registered; the
    // chat.message probe records what the request pipeline saw
    const ctx = fakeLocationContext()
    let toolsAtPipelineRun: readonly string[] = []
    const factory = realEngineWithChatMessageProbe((base) => async (input, output) => {
      toolsAtPipelineRun = (await ctx.tool.list()).map((item) => item.id)
      await base?.(input, output)
    })
    const runtime = await startV2Runtime(ctx, {
      engineFactory: factory,
      sideEffects: createFakeV2SideEffects(),
      engineDeps: { loadConfigChain: isolatedChain() },
    })
    try {
      expect(await toolIdsOf(ctx), "the boot registered the plugin tools").toContain("task")

      // when: the host rebuild drops the editor registrations, then the
      // location's first session is admitted
      await wipeToolRegistry(ctx)
      expect(await toolIdsOf(ctx), "the wipe models the host rebuild").not.toContain("task")
      await ctx.session.create({ id: "ses_slip_a" })
      await ctx.__fire("session", "prompt", {
        sessionID: "ses_slip_a",
        messageID: "msg_slip_a",
        prompt: { text: "Reply with exactly: OQA_A_FINAL" },
        delivery: "steer",
      })

      // then: the request never proceeds on the wiped registry
      expect(toolsAtPipelineRun, "the request pipeline ran on the restored registrations").toContain("task")
      expect(toolsAtPipelineRun, "the request pipeline ran on the restored registrations").toContain("session_list")
      const toolIds = await toolIdsOf(ctx)
      expect(toolIds, "the admission restored the wiped registrations").toContain("task")
      expect(toolIds, "the admission restored the wiped registrations").toContain("session_list")
    } finally {
      await runtime.stop()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })

  test("#given a wipe that lands mid-boot #when startV2Runtime resolves #then the registrations already hold", async () => {
    // given: the real engine boots; the registry rebuild lands right after
    // the last registration adapter ran (the tool registrations exist by
    // then and no later adapter pass heals the wipe), while the boot is
    // still settling
    const ctx = fakeLocationContext()
    const baseCommandTransform = ctx.command.transform.bind(ctx.command)
    let wiped = false
    ctx.command.transform = async (callback) => {
      const result = await baseCommandTransform(callback)
      if (!wiped) {
        wiped = true
        await wipeToolRegistry(ctx)
      }
      return result
    }

    // when
    const runtime = await startV2Runtime(ctx, {
      sideEffects: createFakeV2SideEffects(),
      engineDeps: { loadConfigChain: isolatedChain() },
    })

    // then: setup resolved only after the wipe's restore pass drained
    try {
      const toolIds = await toolIdsOf(ctx)
      expect(toolIds, "setup resolved at the restored registration state").toContain("task")
      expect(toolIds, "setup resolved at the restored registration state").toContain("session_list")
    } finally {
      await runtime.stop()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })

  test("#given the registry serves the default model only after the hold #when the first session is admitted #then the first request runs with the host serving that model", async () => {
    // given: the second variant of the CI first-session race (parity run
    // 46477285238): the configured default model openai/gpt-fake is absent
    // from the host registry when the first prompt lands; the fake model
    // server recorded zero requests while the assistant message carried the
    // host fallback opencode/big-pickle. The chat.message probe records the
    // host's own served answer (ctx.model.default) at pipeline run, with the
    // fallback model materialized first so the served view starts away from
    // the configured pair.
    const ctx = fakeLocationContext()
    let servedAtRun: { providerID: string; modelID: string } | undefined
    const factory = realEngineWithChatMessageProbe((base) => async (input, output) => {
      const served = (await ctx.model.default()).data
      servedAtRun = served === null ? undefined : { providerID: served.providerID, modelID: served.modelID }
      await base?.(input, output)
    })
    const runtime = await startV2Runtime(ctx, {
      engineFactory: factory,
      sideEffects: createFakeV2SideEffects(),
      engineDeps: { loadConfigChain: isolatedChain() },
    })
    try {
      await ctx.provider.transform((editor) => {
        editor.add({
          info: buildProviderMirror("opencode", {}),
          models: [buildModelMirror("opencode", "big-pickle", {})],
        })
      })
      await ctx.model.transform((editor) => {
        editor.default.set("openai", "gpt-fake")
      })
      expect(
        (await ctx.model.default()).data?.modelID,
        "the host served the fallback model before the configured default materialized",
      ).toBe("big-pickle")
      expect(await ctx.model.list().then((envelope) => envelope.data.map((model) => model.modelID))).not.toContain(
        "gpt-fake",
      )

      // when: the location's first session is admitted while the registry
      // still lacks the default; the model materializes 50ms later, behind
      // the hold (real timer, no settle)
      await ctx.session.create({ id: "ses_slip_model" })
      const admitted = ctx.__fire("session", "prompt", {
        sessionID: "ses_slip_model",
        messageID: "msg_slip_model",
        prompt: { text: "Reply with exactly: OQA_MODEL_FINAL" },
        delivery: "steer",
      })
      const materialized = new Promise<void>((resolve) => {
        setTimeout(() => {
          void ctx.provider
            .transform((editor) => {
              editor.add({
                info: buildProviderMirror("openai", {}),
                models: [buildModelMirror("openai", "gpt-fake", {})],
              })
            })
            .then(() => resolve())
        }, 50)
      })
      await admitted
      await materialized

      // then: the request never ran ahead of the host; it ran only once the
      // host's own served answer carried the configured pair, exactly what
      // the host's Model.default would have carried into the request
      expect(servedAtRun, "the first request ran with the host serving the configured default").toEqual({
        providerID: "openai",
        modelID: "gpt-fake",
      })
    } finally {
      await runtime.stop()
      releaseAllPromptAsyncReservationsForTesting()
    }
  })
})
