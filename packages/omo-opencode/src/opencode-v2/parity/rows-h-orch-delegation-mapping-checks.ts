import { expect } from "./bun-test-shim"

import { createFakeV2Context } from "./fake-v2-context"
import { createV2ClientShim } from "../client/v2-client-shim"
import type { V2HookContextEvent } from "../hooks/context-message-codec"
import { applySessionPromptParams } from "../../shared/session-prompt-params-helpers"
import { clearSessionPromptParams } from "../../shared/session-prompt-params-state"
import {
  childSessionIDOf,
  createDelegationParent,
  DELEGATION_PARENT,
  delegationBoot,
  stopDelegation,
  withIsolatedDelegationEnvironment,
} from "./rows-h-orch-delegation-checks"

// The create-mapping and category-routing check bodies of the wave-4 H-ORCH
// delegation rows (plan task 30), driven through the shared harness of
// rows-h-orch-delegation-checks.ts.

async function checkCreateMapping(): Promise<void> {
  // given
  const ctx = createFakeV2Context()
  const shim = createV2ClientShim(ctx)
  const body = {
    parentID: DELEGATION_PARENT,
    title: "[quick] probe (@sisyphus-junior subagent)",
    agent: "sisyphus-junior",
    model: { providerID: "openai", modelID: "gpt-x", variant: "high" },
    permission: [{ permission: "question", action: "deny", pattern: "*" }],
  }
  await createDelegationParent(ctx)

  // when
  const created = await shim.session.create({ body } as Parameters<typeof shim.session.create>[0])
  await shim.session.create({ body: { title: "plain session" } })

  // then
  const v2Input = ctx.__calls
    .filter((call) => call.op === "session.create")
    .map((call) => call.args[0] as { parentID?: unknown })
    .find((input) => input?.parentID === DELEGATION_PARENT) as Record<string, unknown> | undefined
  expect(v2Input).toMatchObject({
    parentID: DELEGATION_PARENT,
    title: "[quick] probe (@sisyphus-junior subagent)",
    agent: "sisyphus-junior",
    model: { id: "gpt-x", providerID: "openai", variant: "high" },
    permissions: [{ action: "question", resource: "*", effect: "deny" }],
  })
  expect(created.data?.parentID).toBe(DELEGATION_PARENT)
  const childID = childSessionIDOf(ctx)
  const metadata = ctx.__sessions.get(childID)?.info.metadata as Record<string, unknown> | undefined
  expect(metadata?.["omo.delegate"]).toEqual({
    parentID: DELEGATION_PARENT,
    agent: "sisyphus-junior",
    questionDenied: true,
  })
  const plainID = [...ctx.__sessions.keys()].find((id) => id !== DELEGATION_PARENT && id !== childID)
  const plainMetadata = plainID === undefined ? undefined : ctx.__sessions.get(plainID)?.info.metadata
  expect(plainMetadata?.["omo.delegate"]).toBeUndefined()
}

async function checkCategoryRouting(): Promise<void> {
  // given: the routing state sendSyncPrompt records for a delegation child
  const booted = await delegationBoot()
  const ctx = booted.ctx
  const childID = "ses_del_route"
  await ctx.session.create({ id: childID })
  applySessionPromptParams(childID, {
    providerID: "openai",
    modelID: "gpt-fake",
    temperature: 0.25,
    top_p: 0.5,
    maxTokens: 1024,
  })
  try {
    // when: the task-17 context hook drives the request payload
    const event: V2HookContextEvent = {
      sessionID: childID,
      agent: "sisyphus-junior",
      model: { id: "gpt-fake", providerID: "openai" },
      system: [{ type: "text", text: "base prompt" }],
      messages: [],
      options: {},
      tools: {},
    }
    await ctx.__fire("session", "context", event)

    // then
    expect(event.options["temperature"]).toBe(0.25)
    expect(event.options["topP"]).toBe(0.5)
    expect(event.options["maxTokens"]).toBe(1024)
  } finally {
    clearSessionPromptParams(childID)
    await stopDelegation(booted)
  }
}

export async function checkDelegationCreateMapping(): Promise<void> {
  await withIsolatedDelegationEnvironment(checkCreateMapping)
}

export async function checkDelegationCategoryRouting(): Promise<void> {
  await withIsolatedDelegationEnvironment(checkCategoryRouting)
}
