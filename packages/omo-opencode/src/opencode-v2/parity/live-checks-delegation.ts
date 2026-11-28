import { fail, pass, readText, type LiveCheck, type LiveCheckContext, type LiveScenarioRun } from "./live-check-context"

// Live check L-13 (plan task 30): the task tool creates a child session
// bound to the subagent agent and returns the V1 metadata block. Scenario f
// drives a sync `task` tool call against the fake model (the child answers
// from the same scripted steps); the parent context capture carries the tool
// result and GET /api/session carries the created child.

type ListedSession = { readonly id?: unknown; readonly parentID?: unknown; readonly title?: unknown }

function scenarioOf(ctx: LiveCheckContext, key: string): LiveScenarioRun | undefined {
  return (ctx.manifest.scenarios as Record<string, LiveScenarioRun | undefined>)[key]
}

function sessionsListOf(raw: string): ListedSession[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return []
  }
  const data = (parsed as { data?: unknown } | null)?.data
  return Array.isArray(data) ? (data as ListedSession[]) : Array.isArray(parsed) ? (parsed as ListedSession[]) : []
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

export const checkTaskToolDelegation: LiveCheck = async (ctx) => {
  const scenario = scenarioOf(ctx, "f")
  if (scenario === undefined) {
    return fail("manifest carries no scenario f", "L-13 FAIL: scenario f missing from the manifest.\n")
  }
  const contextCapture = readText(`${ctx.outDir}/context-f.json`)
  const sessionsRaw = readText((ctx.manifest as { sessionsFile?: string }).sessionsFile ?? "")
  const sessions = sessionsListOf(sessionsRaw)
  const child = sessions.find(
    (session) =>
      session.parentID === scenario.sessionID &&
      isNonEmptyString(session.title) &&
      session.title.includes("(@explore subagent)"),
  )
  const metadataPresent = contextCapture.includes("<task_metadata>") && contextCapture.includes("subagent: explore")
  const completedPresent = contextCapture.includes("Task completed in")
  // The continuation capture proves the shim waited for the SECOND execution
  // on the completed child: the f2 parent carries the second answer and never
  // the first child answer (which lives only in the old child's context).
  const continuationCapture = readText(`${ctx.outDir}/context-f2.json`)
  const secondAnswerPresent = continuationCapture.includes("OQA_F2_CONT_FINAL")
  const staleFirstAnswerAbsent = !continuationCapture.includes("OQA_F_CHILD_FINAL")
  const childLine = child === undefined ? "MISSING" : `${String(child.id)} "${child.title}"`
  const evidence = [
    `L-13 ${metadataPresent && completedPresent && child !== undefined && secondAnswerPresent && staleFirstAnswerAbsent ? "PASS" : "FAIL"}: task tool child session + V1 metadata block + second-execution continuation.`,
    `parent sessionID: ${scenario.sessionID}`,
    `parent context capture: ${ctx.outDir}/context-f.json (${contextCapture.length} bytes)`,
    `tool result carries 'Task completed in': ${completedPresent}`,
    `tool result carries the <task_metadata> block with subagent: explore: ${metadataPresent}`,
    `sessions capture: ${(ctx.manifest as { sessionsFile?: string }).sessionsFile ?? "(missing)"} (${sessions.length} rows)`,
    `child session bound to the parent with the explore title: ${childLine}`,
    `continuation capture: ${ctx.outDir}/context-f2.json (${continuationCapture.length} bytes)`,
    `continuation (task_id lane) carries the SECOND answer OQA_F2_CONT_FINAL: ${secondAnswerPresent}`,
    `continuation carries no stale FIRST answer OQA_F_CHILD_FINAL: ${staleFirstAnswerAbsent}`,
    "",
  ].join("\n")
  if (!completedPresent) return fail("the task tool result never completed in the parent context", evidence)
  if (!metadataPresent) return fail("the <task_metadata> block is missing from the parent context", evidence)
  if (child === undefined) return fail("no child session with the parent linkage and the subagent title", evidence)
  if (!secondAnswerPresent) return fail("the continuation capture carries no second-execution answer", evidence)
  if (!staleFirstAnswerAbsent)
    return fail("the continuation returned the stale first answer instead of the second", evidence)
  return pass(
    "the task tool created a child session bound to the explore agent, returned the V1 metadata block, and the task_id continuation returned the second execution's answer",
    evidence,
  )
}
