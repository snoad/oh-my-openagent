import {
  countLiteral,
  fail,
  pass,
  readText,
  type LiveCheck,
  type LiveCheckContext,
  type LiveScenarioRun,
} from "./live-check-context"

// Live check L-25 (plan task 32): explicit compaction through the V2 session
// API runs the capture and the restore marker and the session continues.
// Scenario j drives a turn, POSTs /api/session/{id}/compact, waits for the
// plugin's capture and restore hook markers on the sandboxed console capture
// and prompts again. The compaction summary request in the fake model log is
// the LIM-12 evidence surface (whether the host honors an edited system on
// compaction requests). OpenCode 2.4.1 publishes neither compaction
// lifecycle event for a manual compaction (Started only on the automatic
// overflow path, Ended has no server producer), so the verdict rests on the
// summary request, the capture and restore hook markers, the completed
// compaction record and the post-compaction answer; a host that broadcasts
// session.compaction.started/ended would land them in the scenario capture.

function scenarioOf(ctx: LiveCheckContext, key: string): LiveScenarioRun | undefined {
  return (ctx.manifest.scenarios as Record<string, LiveScenarioRun | undefined>)[key]
}

const FIRST_MARKER = "OQA_J_ONE"
const AFTER_MARKER = "OQA_J_AFTER"
const SUMMARY_PROMPT_SNIPPET = "You MUST summarize the conversation above"
const COMPACTING_MARKER = "[opencode-v2] hook experimental.session.compacting fired"
const AUTOCONTINUE_MARKER = "[opencode-v2] hook experimental.compaction.autocontinue fired"

export const checkExplicitCompactionLive: LiveCheck = async (ctx) => {
  const scenario = scenarioOf(ctx, "j")
  if (scenario === undefined) {
    return fail("manifest carries no scenario j", "L-25 FAIL: scenario j missing from the manifest.\n")
  }
  const requests = readText(scenario.requestsFile)
  const summaryRequests = countLiteral(requests, SUMMARY_PROMPT_SNIPPET)
  const consoleLog = readText(ctx.pluginLogPath)
  const compactingMarkers = countLiteral(consoleLog, COMPACTING_MARKER)
  const autocontinueMarkers = countLiteral(consoleLog, AUTOCONTINUE_MARKER)
  const context = readText(`${ctx.outDir}/context-j.json`)
  const firstLanded = context.includes(FIRST_MARKER)
  const afterLanded = context.includes(AFTER_MARKER)
  const compactionEvents = readText(scenario.eventsFile)
  const startedEvent = compactionEvents.includes("session.compaction.started")
  const endedEvent = compactionEvents.includes("session.compaction.ended")
  const compactionCompleted =
    (context.includes('"status": "completed"') || context.includes('"status":"completed"')) &&
    (context.includes('"type": "compaction"') || context.includes('"type":"compaction"'))
  // the driver serves three locations in one host process, so every runtime's
  // compaction adapter drives the restore for the session's own compaction;
  // the exactly-once semantics hold per runtime and the restore write is
  // idempotent metadata
  const ok =
    summaryRequests > 0 && compactingMarkers > 0 && autocontinueMarkers > 0 && compactionCompleted && afterLanded
  const evidence = [
    `L-25 ${ok ? "PASS" : "FAIL"}: explicit compaction ran the capture and restore markers and the session continued.`,
    `parent sessionID: ${scenario.sessionID}`,
    `compaction summary requests in the fake model log: ${String(summaryRequests)}x (want at least 1; LIM-12 evidence)`,
    `compacting hook markers on the sandboxed console capture: ${String(compactingMarkers)}x (want at least 1)`,
    `autocontinue hook markers on the sandboxed console capture: ${String(autocontinueMarkers)}x (want at least 1; one per served location runtime)`,
    `post-compaction answer marker in the session context: ${afterLanded ? "present" : "MISSING"}`,
    `completed compaction record in the session context: ${String(compactionCompleted)}`,
    `compaction lifecycle events in the scenario capture: started=${String(startedEvent)} ended=${String(endedEvent)} (not published by 2.4.1 for a manual compaction; reported for a host that broadcasts them)`,
    `requests capture: ${scenario.requestsFile}`,
    "",
  ].join("\n")
  if (summaryRequests === 0) return fail("the host never issued the compaction summary request", evidence)
  if (compactingMarkers === 0) return fail("the plugin compaction capture marker never fired", evidence)
  if (autocontinueMarkers === 0) return fail("the plugin compaction restore marker never fired", evidence)
  if (!compactionCompleted) return fail("the session carries no completed compaction record", evidence)
  if (!afterLanded) return fail("the session never continued after the compaction", evidence)
  return pass(
    "explicit compaction through the V2 session API completed with a summary, ran the capture and restore markers and the session continued with the post-compaction answer",
    evidence,
  )
}
