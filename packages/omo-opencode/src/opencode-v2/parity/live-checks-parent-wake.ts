import { fail, pass, readText, type LiveCheck, type LiveCheckContext, type LiveScenarioRun } from "./live-check-context"

// Live check L-26 (plan task 31): a finished background subagent session
// wakes its parent exactly once. Scenario h launches a background task (the
// task tool with run_in_background: true), the child answers from the next
// scripted step, the manager completion poller wakes the parent, and the
// evidence chain is: the child session bound to the parent, the wake
// notification recorded once in the parent context, the notification
// reaching the fake model as the parent's next admitted prompt, and exactly
// one accepted wake dispatch marker in the plugin log.

type ListedSession = { readonly id?: unknown; readonly parentID?: unknown; title?: unknown }

function scenarioOf(ctx: LiveCheckContext, key: string): LiveScenarioRun | undefined {
  return (ctx.manifest.scenarios as Record<string, LiveScenarioRun | undefined>)[key]
}

type WakeManifest = { readonly pluginFileLog?: string }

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

function occurrencesOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

const WAKE_NOTIFICATION_MARKER = "BACKGROUND TASK COMPLETED"
const WAKE_DISPATCH_MARKER = "Sent deferred parent wake"

export const checkBackgroundParentWake: LiveCheck = async (ctx) => {
  const scenario = scenarioOf(ctx, "h")
  if (scenario === undefined) {
    return fail("manifest carries no scenario h", "L-26 FAIL: scenario h missing from the manifest.\n")
  }
  const contextCapture = readText(`${ctx.outDir}/context-h.json`)
  const sessionsH = readText(`${ctx.outDir}/sessions-h.json`)
  const requests = readText(scenario.requestsFile ?? "")
  const pluginLog = readText((ctx.manifest as WakeManifest).pluginFileLog ?? "")
  const sessions = sessionsListOf(sessionsH)
  const child = sessions.find(
    (session) =>
      session.parentID === scenario.sessionID &&
      isNonEmptyString(session.title) &&
      session.title.includes("(@explore subagent)"),
  )
  const wakeAdmissions = occurrencesOf(contextCapture, WAKE_NOTIFICATION_MARKER)
  const wakeRequests = occurrencesOf(requests, WAKE_NOTIFICATION_MARKER)
  const wakeDispatches = occurrencesOf(pluginLog, WAKE_DISPATCH_MARKER)
  const childLine = child === undefined ? "MISSING" : `${String(child.id)} "${child.title}"`
  const ok = child !== undefined && wakeAdmissions === 1 && wakeRequests >= 1 && wakeDispatches === 1
  const evidence = [
    `L-26 ${ok ? "PASS" : "FAIL"}: background parent wake landed exactly once.`,
    `parent sessionID: ${scenario.sessionID}`,
    `parent context capture: ${ctx.outDir}/context-h.json (${contextCapture.length} bytes)`,
    `wake notification recorded in the parent context: ${wakeAdmissions}x (want exactly 1)`,
    `wake notification reached the fake model requests: ${wakeRequests}x (want at least 1)`,
    `accepted wake dispatch markers in the plugin log: ${wakeDispatches}x (want exactly 1)`,
    `sessions capture: ${ctx.outDir}/sessions-h.json (${sessions.length} rows)`,
    `child session bound to the parent with the explore title: ${childLine}`,
    "",
  ].join("\n")
  if (child === undefined)
    return fail("no background child session bound to the parent with the explore title", evidence)
  if (wakeAdmissions === 0) return fail("the wake notification never reached the parent session context", evidence)
  if (wakeAdmissions > 1)
    return fail(`the parent was woken ${String(wakeAdmissions)} times, not exactly once`, evidence)
  if (wakeRequests === 0) return fail("the wake admission never became a parent model request", evidence)
  if (wakeDispatches === 0) return fail("the plugin log carries no accepted wake dispatch marker", evidence)
  if (wakeDispatches > 1)
    return fail(`the plugin log carries ${String(wakeDispatches)} accepted wake dispatches`, evidence)
  return pass(
    "the finished background child woke its parent exactly once: one child session bound to the parent, one wake notification in the parent context, one parent model request carrying it, one accepted wake dispatch marker",
    evidence,
  )
}
