import { writeFileSync } from "node:fs"

import { apiJson, apiPostJson } from "./live-check-api"
import { fail, pass, readRequestBodies, type LiveCheck } from "./live-check-context"

// Live check L-28: the permission rule-order probe. A session created with
// the native SessionCreateInput.agent field bound to the plugin-registered
// multimodal-looker agent (its V1 allowlist {"*": "deny", read: "allow"}
// projects to a ruleset that opens with deny-all then read-allow and ends
// with a trailing wildcard allow) drives REAL read and grep tool calls; the follow-up
// model requests carry each call's function_call_output. A control session carries a
// create-time session-level read deny whose refused (or not refused) read calibrates
// whether the host enforces denies at all, making the looker matrix interpretable as
// first-match vs last-match. With expectRead/expectGrep ("allow" | "deny") in the
// manifest the row asserts the post-fix outcome instead of only documenting.

type LookerProbeManifest = {
  readonly lookerProbe?: { readonly requestsFile?: string; readonly expectRead?: string; readonly expectGrep?: string }
}

type CallObservation = { readonly callId: string; readonly name: string; readonly output: string }
type SessionRecord = { readonly agent: string; readonly permissions: string }

const LOOKER_PROMPT = "Read parity-file.txt, then grep this project for the word parity, then finish."
const CONTROL_PERMISSIONS = [{ action: "read", resource: "*", effect: "deny" }] as const
const PARITY_LINE = "parity row nine file"

function idOfCreated(body: unknown): string | undefined {
  const info = ((body as { data?: unknown } | null)?.data ?? body) as { id?: unknown } | undefined
  return typeof info?.id === "string" && info.id.length > 0 ? info.id : undefined
}

function sessionRecordOf(body: unknown): SessionRecord {
  const info = ((body as { data?: unknown } | null)?.data ?? body) as
    { agent?: unknown; permissions?: unknown } | undefined
  if (info === null || typeof info !== "object") return { agent: "UNREADABLE", permissions: "UNREADABLE" }
  return {
    agent: typeof info.agent === "string" ? info.agent : "none",
    permissions: JSON.stringify(info.permissions ?? null),
  }
}

function toolOutputText(raw: unknown): string {
  if (typeof raw === "string") return raw
  return JSON.stringify(raw) ?? ""
}

// Walks the request bodies in order: a function_call record registers the
// scripted call, the matching function_call_output completes it with the
// model-visible result text. Auxiliary requests carry no tool records.
function observeCalls(lines: readonly string[]): Map<string, CallObservation> {
  const calls = new Map<string, { name: string }>()
  const done = new Map<string, CallObservation>()
  for (const line of lines) {
    let body: unknown
    try {
      body = JSON.parse(line)
    } catch {
      continue
    }
    const input = (body as { input?: unknown }).input
    if (!Array.isArray(input)) continue
    for (const item of input) {
      if (item === null || typeof item !== "object") continue
      const record = item as { type?: unknown; name?: unknown; call_id?: unknown; output?: unknown }
      if (record.type === "function_call" && typeof record.call_id === "string" && typeof record.name === "string") {
        calls.set(record.call_id, { name: record.name })
      }
      if (record.type === "function_call_output" && typeof record.call_id === "string" && calls.has(record.call_id)) {
        const call = calls.get(record.call_id)
        if (call !== undefined && !done.has(record.call_id))
          done.set(record.call_id, { callId: record.call_id, name: call.name, output: toolOutputText(record.output) })
      }
    }
  }
  return done
}

const namedObservations = (observations: Map<string, CallObservation>, name: string): CallObservation[] =>
  [...observations.values()].filter((entry) => entry.name === name)

function lookerRulesetText(agentsBody: unknown): string {
  const data = (agentsBody as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return "UNAVAILABLE (GET /api/agent unreadable)"
  for (const entry of data) {
    if (entry === null || typeof entry !== "object") continue
    const record = entry as { id?: unknown; permissions?: unknown }
    if (record.id !== "multimodal-looker") continue
    const rules = Array.isArray(record.permissions) ? (record.permissions as unknown[]) : []
    return `entries=${rules.length} first=${JSON.stringify(rules[0] ?? null)} last=${JSON.stringify(rules.at(-1) ?? null)}`
  }
  return "MISSING (no multimodal-looker entry in GET /api/agent)"
}

async function awaitNamedOutput(file: string, tool: string, min: number, ms: number): Promise<CallObservation[]> {
  const deadline = Date.now() + ms
  let found = namedObservations(observeCalls(readRequestBodies(file)), tool)
  while (Date.now() < deadline && found.length < min) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    found = namedObservations(observeCalls(readRequestBodies(file)), tool)
  }
  return found
}

function excerpt(text: string): string {
  return text
    .split("\n")
    .slice(0, 10)
    .map((line) => `  | ${line}`)
    .join("\n")
}

function lookerCreateBody(parentID: string, title: string, permissions?: readonly unknown[]): Record<string, unknown> {
  return {
    parentID,
    agent: "multimodal-looker",
    model: { id: "gpt-fake", providerID: "openai" },
    title,
    ...(permissions === undefined ? {} : { permissions }),
  }
}

function verdictOf(observed: CallObservation | undefined): string {
  if (observed === undefined) return "NOT OBSERVED"
  return observed.output.includes(PARITY_LINE) ? "ALLOWED" : "DENIED"
}

async function writeContext(outDir: string, file: string, body: unknown): Promise<void> {
  writeFileSync(`${outDir}/${file}`, JSON.stringify(body ?? null, null, 2) + "\n")
}

export const checkLookerPermissionOrder: LiveCheck = async (ctx) => {
  const manifest = ctx.manifest as typeof ctx.manifest & LookerProbeManifest
  const probe = manifest.lookerProbe
  if (probe?.requestsFile === undefined)
    return fail(
      "manifest carries no lookerProbe.requestsFile",
      "L-28 FAIL: the driver staged no looker probe scenario.\n",
    )
  const requestsFile = probe.requestsFile
  const rulesetText = lookerRulesetText(await apiJson(ctx, "/api/agent"))
  const parentID = idOfCreated(await apiPostJson(ctx, "/api/session", { title: "v2 parity looker parent" }))
  if (parentID === undefined) {
    return fail("the parent session create failed", "L-28 FAIL: POST /api/session returned no parent session id.\n")
  }
  const sidA = idOfCreated(await apiPostJson(ctx, "/api/session", lookerCreateBody(parentID, "v2 parity looker probe")))
  if (sidA === undefined)
    return fail("the looker session create failed", `L-28 FAIL: agent create returned no id (parent ${parentID}).\n`)
  const recordA = sessionRecordOf(await apiJson(ctx, `/api/session/${sidA}`))
  await apiPostJson(ctx, `/api/session/${sidA}/prompt`, { text: LOOKER_PROMPT }, 120_000)
  const [readA] = await awaitNamedOutput(requestsFile, "read", 1, 120_000)
  await new Promise((resolve) => setTimeout(resolve, 3000))
  await apiPostJson(ctx, `/api/session/${sidA}/prompt`, { text: LOOKER_PROMPT }, 120_000)
  const [grepA] = await awaitNamedOutput(requestsFile, "grep", 1, 120_000)
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const control = lookerCreateBody(parentID, "v2 parity looker control", CONTROL_PERMISSIONS)
  const sidB = idOfCreated(await apiPostJson(ctx, "/api/session", control))
  if (sidB === undefined)
    return fail("the control session create failed", `L-28 FAIL: control create returned no id (parent ${parentID}).\n`)
  const recordB = sessionRecordOf(await apiJson(ctx, `/api/session/${sidB}`))
  await apiPostJson(ctx, `/api/session/${sidB}/prompt`, { text: LOOKER_PROMPT }, 120_000)
  const readsAll = await awaitNamedOutput(requestsFile, "read", 2, 120_000)
  const readB = readsAll[1]
  await apiPostJson(ctx, `/api/session/${sidB}/interrupt`, {}, 30_000)
  await writeContext(ctx.outDir, "context-looker.json", await apiJson(ctx, `/api/session/${sidA}/context`))
  await writeContext(ctx.outDir, "context-looker-control.json", await apiJson(ctx, `/api/session/${sidB}/context`))
  const readVerdict = verdictOf(readA)
  const grepVerdict = verdictOf(grepA)
  const controlVerdict = verdictOf(readB)
  const calibrated = controlVerdict === "DENIED" && readB !== undefined
  const evidence = [
    `L-28 DOCUMENTED/ASSERTED: looker permission rule-order probe.`,
    `ruleset under test (GET /api/agent multimodal-looker permissions): ${rulesetText}`,
    `parent sessionID: ${parentID}`,
    `looker sessionID: ${sidA} record agent=${recordA.agent} permissions=${recordA.permissions}`,
    `control sessionID: ${sidB} record agent=${recordB.agent} permissions=${recordB.permissions}`,
    `observed matrix: read=${readVerdict} grep=${grepVerdict} control(session-level read deny)=${controlVerdict}`,
    `calibration: ${calibrated ? "the permission channel refused the control read, so the looker matrix is decisive" : "the control read was not refused; the matrix shows what the host permitted, the deny channel was not proven"}`,
    readA === undefined ? "read call: never attempted" : `read call ${readA.callId} output:\n${excerpt(readA.output)}`,
    grepA === undefined ? "grep call: never attempted" : `grep call ${grepA.callId} output:\n${excerpt(grepA.output)}`,
    readB === undefined
      ? "control read call: never attempted"
      : `control read call ${readB.callId} output:\n${excerpt(readB.output)}`,
    "",
  ].join("\n")
  if (readA === undefined || grepA === undefined || readB === undefined)
    return fail("the probe did not observe all three tool calls with model-visible outputs", evidence)
  const { expectRead, expectGrep } = probe
  if (expectRead !== undefined || expectGrep !== undefined) {
    const readOk = expectRead === undefined || readVerdict === expectRead.toUpperCase()
    const grepOk = expectGrep === undefined || grepVerdict === expectGrep.toUpperCase()
    const summary = `looker matrix read=${readVerdict} grep=${grepVerdict} control=${controlVerdict} vs expected read=${expectRead ?? "any"} grep=${expectGrep ?? "any"}`
    return readOk && grepOk ? pass(summary, evidence) : fail(summary, evidence)
  }
  return pass(
    `looker probe documented read=${readVerdict} grep=${grepVerdict} control=${controlVerdict} (${calibrated ? "deny channel proven" : "deny channel not proven"})`,
    evidence,
  )
}
