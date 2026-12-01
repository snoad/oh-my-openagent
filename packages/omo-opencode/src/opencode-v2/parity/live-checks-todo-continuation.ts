import {
  countLiteral,
  fail,
  pass,
  readText,
  type LiveCheck,
  type LiveCheckContext,
  type LiveScenarioRun,
} from "./live-check-context"

// Live check L-12 (plan task 32): a session left with pending todos receives
// exactly one idle continuation and then goes idle; no loop. Scenario i runs
// a turn that writes one completed and one pending todo; the boulder
// continuation fires once (its directive reaching the fake model requests
// once), the scripted continuation turn completes every todo and the
// completed turn closes the session idle with no further continuation.

function scenarioOf(ctx: LiveCheckContext, key: string): LiveScenarioRun | undefined {
  return (ctx.manifest.scenarios as Record<string, LiveScenarioRun | undefined>)[key]
}

const CONTINUATION_DIRECTIVE = "[SYSTEM DIRECTIVE: OH-MY-OPENCODE - TODO CONTINUATION]"
const TURN_ONE_MARKER = "OQA_I_TURN1"
const ALL_DONE_MARKER = "OQA_I_ALL_DONE"

// The admitted continuation count: every request whose newest user message
// is the continuation directive starts one admission; the follow-up request
// after the continuation turn's tool call repeats the same newest user
// message, so only the rising edges count.
function continuationAdmissionCount(requestsFileText: string): number {
  let count = 0
  let previousHadDirective = false
  for (const line of requestsFileText.split("\n")) {
    if (line.trim() === "") continue
    let lastUserText = ""
    try {
      const parsed = JSON.parse(line) as { input?: unknown }
      const input = Array.isArray(parsed.input) ? parsed.input : []
      for (const item of input) {
        const message = item as { type?: unknown; role?: unknown; content?: unknown }
        if (message.type !== "message" || message.role !== "user" || !Array.isArray(message.content)) continue
        for (const part of message.content) {
          const text = part as { type?: unknown; text?: unknown }
          if (text.type === "input_text" && typeof text.text === "string") lastUserText = text.text
        }
      }
    } catch {
      continue
    }
    const hasDirective = lastUserText.includes(CONTINUATION_DIRECTIVE)
    if (hasDirective && !previousHadDirective) count += 1
    previousHadDirective = hasDirective
  }
  return count
}

export const checkTodoContinuationLive: LiveCheck = async (ctx) => {
  const scenario = scenarioOf(ctx, "i")
  if (scenario === undefined) {
    return fail("manifest carries no scenario i", "L-12 FAIL: scenario i missing from the manifest.\n")
  }
  const requests = readText(scenario.requestsFile)
  const context = readText(`${ctx.outDir}/context-i.json`)
  const directiveCount = continuationAdmissionCount(requests)
  const turnOneLanded = context.includes(TURN_ONE_MARKER)
  const allDoneLanded = context.includes(ALL_DONE_MARKER)
  const todoWrites = countLiteral(context, '"todowrite"')
  const ok = directiveCount === 1 && turnOneLanded && allDoneLanded
  const evidence = [
    `L-12 ${ok ? "PASS" : "FAIL"}: the pending-todo session received exactly one idle continuation and closed idle.`,
    `parent sessionID: ${scenario.sessionID}`,
    `requests capture: ${scenario.requestsFile} (${requests.length} bytes)`,
    `continuation admissions in the fake model requests: ${String(directiveCount)}x (want exactly 1)`,
    `turn one marker in the session context: ${turnOneLanded ? "present" : "MISSING"}`,
    `completed-turn marker in the session context: ${allDoneLanded ? "present" : "MISSING"}`,
    `todowrite calls visible in the session context: ${String(todoWrites)}`,
    "",
  ].join("\n")
  if (!turnOneLanded) return fail("the first turn never landed in the session context", evidence)
  if (directiveCount === 0) return fail("the todo continuation never reached the fake model requests", evidence)
  if (directiveCount > 1)
    return fail(`the session received ${String(directiveCount)} continuations, not exactly one`, evidence)
  if (!allDoneLanded) return fail("the continuation turn never completed the todos", evidence)
  return pass(
    "the pending-todo session received exactly one idle continuation: the boulder directive reached the fake model once, the continuation turn completed every todo and the session closed idle with no loop",
    evidence,
  )
}
