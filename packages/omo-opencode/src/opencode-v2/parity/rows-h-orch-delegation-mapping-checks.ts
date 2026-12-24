import { expect } from "./bun-test-shim"

import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

import { createFakeV2Context } from "./fake-v2-context"
import { createV2ClientShim } from "../client/v2-client-shim"
import type { V2HookContextEvent } from "../hooks/context-message-codec"
import { applySessionPromptParams } from "../../shared/session-prompt-params-helpers"
import { clearSessionPromptParams } from "../../shared/session-prompt-params-state"
import { TEAM_TOOL_DENYLIST } from "../../shared/agent-tool-restrictions"
import { buildDelegationSessionPermission } from "../../shared/question-denied-session-permission"
import {
  childSessionIDOf,
  createDelegationParent,
  DELEGATION_PARENT,
  delegationBoot,
  stopDelegation,
  withIsolatedDelegationEnvironment,
} from "./rows-h-orch-delegation-checks"

// The create-mapping and category-routing check bodies of the wave-4 H-ORCH
// delegation rows, driven through the shared harness of
// rows-h-orch-delegation-checks.ts.

// The pinned 2.4.1 client-generated create input carries the whole V1
// delegation body natively (the disproved candidate LIM-16), so the shim
// mapping is a field rename. The declaration read pins that surface.
function assertSessionCreateInputSurface(): void {
  const clientTypes = readFileSync(
    join(
      createRequire(import.meta.url).resolve("@opencode/client/package.json"),
      "..",
      "dist",
      "promise",
      "generated",
      "types.d.ts",
    ),
    "utf8",
  )
  const start = clientTypes.indexOf("export type SessionCreateInput = {")
  if (start === -1) throw new Error("the SessionCreateInput declaration moved")
  const section = clientTypes.slice(start, clientTypes.indexOf("export type SessionCreateOutput", start))
  for (const field of [
    "readonly parentID?: string | null | undefined;",
    "readonly agent?: string | null | undefined;",
    "readonly model?: {",
    "readonly permissions?:",
  ]) {
    if (!section.includes(field)) throw new Error(`the pinned SessionCreateInput lost ${field}`)
  }
}

async function checkCreateMapping(): Promise<void> {
  // given
  assertSessionCreateInputSurface()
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
  expect(childSessionIDOf(ctx)).toBeDefined()

  // The team-on delegation bodies (the manager background-launch shape and the
  // sync-session-creator shape) carry the question deny plus the 12-entry team
  // tool denylist, and the mapping keeps that order into the native permissions.
  const teamOnPermission = buildDelegationSessionPermission({ includeTeamToolDenylist: true })
  const expectedTeamOnPermissions = [
    { action: "question", resource: "*", effect: "deny" },
    ...Object.keys(TEAM_TOOL_DENYLIST).map((tool) => ({ action: tool, resource: "*", effect: "deny" })),
  ]
  const backgroundLaneBody = {
    parentID: DELEGATION_PARENT,
    title: "[quick] probe (@sisyphus-junior subagent)",
    model: { providerID: "openai", modelID: "gpt-x", variant: "high" },
    permission: teamOnPermission,
  }
  const syncLaneBody = { ...backgroundLaneBody, agent: "sisyphus-junior" }
  await shim.session.create({ body: backgroundLaneBody } as Parameters<typeof shim.session.create>[0])
  await shim.session.create({ body: syncLaneBody } as Parameters<typeof shim.session.create>[0])
  const delegationCreateInputs = ctx.__calls
    .filter((call) => call.op === "session.create")
    .map((call) => call.args[0] as Record<string, unknown>)
    .filter((input) => input?.parentID === DELEGATION_PARENT)
  expect(delegationCreateInputs).toHaveLength(3)
  for (const input of delegationCreateInputs.slice(1)) {
    expect(input.parentID).toBe(DELEGATION_PARENT)
    expect(input.title).toBe("[quick] probe (@sisyphus-junior subagent)")
    expect(input.model).toEqual({ id: "gpt-x", providerID: "openai", variant: "high" })
    expect(input.permissions).toEqual(expectedTeamOnPermissions)
  }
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
    // when: the context hook drives the request payload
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
