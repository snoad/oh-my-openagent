import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

import { createFakeV2Context } from "./fake-v2-context"
import { recordSessionModelOverride, resetSessionModelOverridesForTesting } from "../hooks/model-override-store"
import { registerModelResolveAdapter, type V2ModelResolveEvent } from "../hooks/adapt-model-resolve"
import type { IsRow } from "./rows"
import type { V2Limit } from "./v2-limits"

// LIM-3 evidence check (task 43 close): the pinned SessionModelResolve
// declaration restricts the mutable model to one provider, and the real
// adapter drops a cross-provider override with exactly one LIM-3 line while a
// same-provider override still switches the model id. Lives outside
// v2-limits.ts for the same 200-line-budget reason as the other lim check
// modules; v2-limits.ts seeds the confirmed entry by reference.

function lim3DeclarationCheck(): void {
  const packageJsonPath = createRequire(import.meta.url).resolve("@opencode/plugin/package.json")
  const declaration = readFileSync(join(packageJsonPath, "..", "dist", "promise", "session.d.ts"), "utf8")
  if (!declaration.includes("export interface SessionModelResolve")) {
    throw new Error("LIM-3: the cited SessionModelResolve declaration moved")
  }
  if (!declaration.includes("another model from the same provider")) {
    throw new Error("LIM-3: the pinned model resolve no longer restricts the switch to one provider")
  }
}

async function lim3AdapterCheck(): Promise<void> {
  resetSessionModelOverridesForTesting()
  const ctx = createFakeV2Context()
  const runtime: Parameters<typeof registerModelResolveAdapter>[0]["runtime"] = {
    directory: ctx.location.directory,
    engine: {},
    tracker: { releasedDeps: new Set(), sharedHandles: [] },
    abort: new AbortController(),
    stop: async () => {},
    stopped: false,
  }
  registerModelResolveAdapter({ ctx, runtime })

  recordSessionModelOverride("ses_lim3", { providerID: "openai", modelID: "gpt-6-ultrawork" })
  const sameProvider: V2ModelResolveEvent = {
    sessionID: "ses_lim3",
    model: { id: "gpt-6", providerID: "openai" },
  }
  await ctx.__fire("session", "experimental.model.resolve", sameProvider)
  if (sameProvider.model.id !== "gpt-6-ultrawork") {
    throw new Error("LIM-3: the same-provider override no longer switches the model id")
  }

  recordSessionModelOverride("ses_lim3", { providerID: "anthropic", modelID: "claude-opus-5" })
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...values: unknown[]) => {
    warnings.push(values.map((value) => String(value)).join(" "))
  }
  const crossProvider: V2ModelResolveEvent = {
    sessionID: "ses_lim3",
    model: { id: "gpt-6", providerID: "openai" },
  }
  try {
    await ctx.__fire("session", "experimental.model.resolve", crossProvider)
  } finally {
    console.warn = originalWarn
  }
  if (crossProvider.model.id !== "gpt-6" || crossProvider.model.providerID !== "openai") {
    throw new Error("LIM-3: the cross-provider override must leave the model untouched")
  }
  if (warnings.length !== 1 || !warnings[0]?.includes("LIM-3")) {
    throw new Error("LIM-3: the cross-provider drop must log exactly one LIM-3 line")
  }
  resetSessionModelOverridesForTesting()
}

const LIM3_IS: IsRow[] = ["IS-4", "IS-13"]

// The confirmed LIM-3 ledger entry, seeded by reference from V2_LIMITS so the
// 200-line ledger budget holds.
export const lim3Limit: V2Limit = {
  id: "LIM-3",
  status: "confirmed",
  is: LIM3_IS,
  reason:
    "cross-provider model switch requested by a chat.message variant: experimental.model.resolve stays within the provider, so the adapter drops the cross-provider override with one log line (task 16; task 43 close)",
  apiEvidence: "promise/session.d.ts#SessionModelResolve",
  gracefulCheck: async () => {
    lim3DeclarationCheck()
    await lim3AdapterCheck()
  },
}
