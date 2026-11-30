import { countLiteral, fail, pass, readCapturedEvents, readText, type LiveCheck, type LiveCheckContext, type LiveScenarioRun } from "./live-check-context"
// Live check L-25 (plan task 32): explicit compaction through the V2 session
// API runs the capture and the restore marker and the session continues.
// Scenario j drives a turn, POSTs /api/session/{id}/compact, and prompts
// again; the evidence chain is the started/ended events for the session, the
// two hook markers in the plugin log and the post-compaction answer in the
// session context. The captured compaction model requests stay in the
// scenario requests file as the LIM-12 evidence (whether the host ignores an
// edited system on compaction requests).

function scenarioOf(ctx: LiveCheckContext, key: string): LiveScenarioRun | undefined {
  return (ctx.manifest.scenarios as Record<string, LiveScenarioRun | undefined>)[key]
}

const FIRST_MARKER = "OQA_J_ONE"
const AFTER_MARKER = "OQA_J_AFTER"

export const checkExplicitCompactionLive: LiveCheck = async (ctx) => {
  const scenario = scenarioOf(ctx, "j")
  if (scenario === undefined) {
    return fail("manifest carries no scenario j", "L-25 FAIL: scenario j missing from the manifest.\n")
  }
  const events = readCapturedEvents(scenario.eventsFile)
  const sessionEvents = events.filter((event) => event.sessionID === scenario.sessionID)
  const started = sessionEvents.some((event) => event.type === "session.compaction.started")
  const ended = sessionEvents.some((event) => event.type === "session.compaction.ended")
  const pluginLog = readText(ctx.manifest.pluginFileLog ?? "")
  const compactingMarkers = countLiteral(pluginLog, "[opencode-v2] hook experimental.session.compacting fired")
  const autocontinueMarkers = countLiteral(pluginLog, "[opencode-v2] hook experimental.compaction.autocontinue fired")
  const context = readText(`${ctx.outDir}/context-j.json`)
  const firstLanded = context.includes(FIRST_MARKER)
  const afterLanded = context.includes(AFTER_MARKER)
  const ok = started && ended && compactingMarkers === 1 && autocontinueMarkers === 1 && firstLanded && afterLanded
  const evidence = [
    `L-25 ${ok ? "PASS" : "FAIL"}: explicit compaction ran the capture and restore markers and the session continued.`,
    `parent sessionID: ${scenario.sessionID}`,
    `compaction events for the session: started=${String(started)} ended=${String(ended)}`,
    `compacting hook markers in the plugin log: ${String(compactingMarkers)}x (want exactly 1)`,
    `autocontinue hook markers in the plugin log: ${String(autocontinueMarkers)}x (want exactly 1)`,
    `pre-compaction turn marker in the session context: ${firstLanded ? "present" : "MISSING"}`,
    `post-compaction answer marker in the session context: ${afterLanded ? "present" : "MISSING"}`,
    `requests capture (LIM-12 evidence): ${scenario.requestsFile}`,
    "",
  ].join("\n")
  if (!started) return fail("the compaction never started for the session", evidence)
  if (!ended) return fail("the compaction never ended for the session", evidence)
  if (compactingMarkers !== 1) return fail(`the compacting marker fired ${String(compactingMarkers)}x, not exactly once`, evidence)
  if (autocontinueMarkers !== 1) return fail(`the autocontinue marker fired ${String(autocontinueMarkers)}x, not exactly once`, evidence)
  if (!firstLanded) return fail("the pre-compaction turn never landed in the session context", evidence)
  if (!afterLanded) return fail("the session never continued after the compaction", evidence)
  return pass(
    "explicit compaction through the V2 session API ran the capture and restore markers exactly once and the session continued with the post-compaction answer",
    evidence,
  )
}
