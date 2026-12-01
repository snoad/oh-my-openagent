import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

import { isAbortError } from "../../shared/is-abort-error"
import { shouldRetryError } from "../../shared/model-error-classifier"
import type { IsRow } from "./rows"
import { mapV2SessionErrorToV1, type V2SessionError } from "../orchestration/error-taxonomy"
import type { V2Limit } from "./v2-limits"

// LIM-9 evidence check (task 33): the recorded host-2.4.1 failure classes
// mapped through the real taxonomy, with what the V1 handler expects versus
// what the host reports for every class without a clean V1 counterpart.
// Lives outside v2-limits-checks.ts because that ledger module sits at the
// 200-line budget; v2-limits.ts seeds the confirmed entry by reference and
// cites this file.

const LIM9_HOST_PAYLOADS: Record<string, V2SessionError> = {
  auth: { type: "provider.auth", message: "v2-fake-model: invalid api key", status: 401 },
  "rate-limit": {
    type: "provider.rate-limit",
    message: "v2-fake-model: rate limited",
    status: 429,
    retryAfterMs: 3000,
  },
  "model-not-found": {
    type: "provider.invalid-request",
    message: "v2-fake-model: model not found",
    status: 404,
    response: { body: '{"code":"model_not_found"}' },
  },
  overflow: {
    type: "provider.invalid-request",
    message: "v2-fake-model: context length exceeded",
    status: 400,
    response: { body: '{"code":"context_length_exceeded"}' },
  },
  transport: { type: "provider.transport", message: "Connection lost while reading the response", status: 200 },
}

function lim9ErrorTaxonomyCheck(): void {
  const mapped = new Map(
    Object.entries(LIM9_HOST_PAYLOADS).map(([key, payload]) => [key, mapV2SessionErrorToV1(payload)]),
  )

  // The transport class has no clean V1 counterpart: a V1 session.error never
  // carried a 200-status mid-stream drop, the runtime-fallback branch cannot
  // retry it (status outside retry_on_errors, no abort identity), and the
  // mapped ProviderConnectionError reaches only the model-fallback branch.
  const transport = mapped.get("transport")
  if (transport?.name !== "ProviderConnectionError") throw new Error("LIM-9: transport class name moved")
  if (isAbortError(transport)) throw new Error("LIM-9: a host transport drop must not read as a user abort")
  if (
    shouldRetryError({ name: transport.name, message: transport.message, statusCode: transport.statusCode }) !== true
  ) {
    throw new Error("LIM-9: the transport class must still advance the model-fallback chain")
  }

  // The model-not-found class is message-shaped on V1 ("Model not found:
  // provider/model") and code-shaped on V2: the mapped message keeps the host
  // text, which carries no provider/model pair, so the model-fallback model
  // extraction falls to the chain default instead of the parsed model.
  const notFound = mapped.get("model-not-found")
  if (notFound?.name !== "ProviderModelNotFoundError") throw new Error("LIM-9: model-not-found class name moved")

  // The overflow class runs the host's own compaction lane (the fixture
  // records session.compaction.started/failed around the failure) while V1
  // left recovery to the plugin; the mapped ContextOverflowError keeps both
  // fallback systems out of the host's lane.
  const overflow = mapped.get("overflow")
  if (overflow?.name !== "ContextOverflowError") throw new Error("LIM-9: overflow class name moved")
  if (shouldRetryError({ name: overflow.name, message: overflow.message, statusCode: overflow.statusCode })) {
    throw new Error("LIM-9: the overflow class must not reach a fallback chain")
  }

  const declaration = readFileSync(schemaDeclarationPath("session-error"), "utf8")
  if (!declaration.includes("readonly retryAfterMs:")) {
    throw new Error("LIM-9: the cited SessionError declaration moved")
  }

  // No V1 owner reads the retry hook's mutable decision, so the adapter
  // registers no retry hook and the host default (retry: false) stays
  // untouched; retries reach V1 through the session.status retry instead.
  const retryHook = readFileSync(
    join(
      createRequire(import.meta.url).resolve("@opencode/plugin/package.json"),
      "..",
      "dist",
      "promise",
      "session.d.ts",
    ),
    "utf8",
  )
  const retryAt = retryHook.indexOf("export interface SessionRetry")
  const retryMember = retryHook.slice(retryAt, retryAt + 400)
  for (const expected of [
    "readonly error: SessionError.Error",
    "readonly attempt: number",
    "decision: SessionRetryDecision",
  ]) {
    if (!retryMember.includes(expected)) throw new Error(`LIM-9: the pinned retry hook surface moved (${expected})`)
  }
}

function schemaDeclarationPath(name: string): string {
  const packageJsonPath = createRequire(import.meta.url).resolve("@opencode/plugin/package.json")
  return join(packageJsonPath, "..", "..", "schema", "dist", `${name}.d.ts`)
}

const LIM9_IS: IsRow[] = ["IS-4", "IS-8", "IS-13"]

// The confirmed LIM-9 ledger entry, seeded by reference from V2_LIMITS so the
// 200-line ledger budget holds.
export const lim9Limit: V2Limit = {
  id: "LIM-9",
  status: "confirmed",
  is: LIM9_IS,
  reason: "provider-error classification: SessionError carries no V1 name; the taxonomy maps the five classes",
  apiEvidence: "promise/session.d.ts#SessionRetry",
  gracefulCheck: lim9ErrorTaxonomyCheck,
}
