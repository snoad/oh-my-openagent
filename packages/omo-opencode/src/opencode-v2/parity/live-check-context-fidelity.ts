import { readGuardMessage } from "./live-check-tool-hooks"
import {
  fail,
  pass,
  readRequestBodies,
  writeEvidenceFile,
  type LiveCheck,
  type LiveCheckContext,
  type LiveCheckOutcome,
  type LiveScenarioRun,
} from "./live-check-context"

// L-27: the request the model sees AFTER a tool call must carry the tool
// arguments the model sent and the tool result the host produced, verbatim.
// Real 2.4.1 shapes (runtime capture): a function_call item carries
// {type, name, call_id, arguments} where arguments is the JSON TEXT of the
// call arguments, and the matching function_call_output carries the same
// call_id plus its output. The scenario C call is the vetoed `cat` shell
// call, so a faithful output starts with the V1 bash-file-read-guard
// WARNING_MESSAGE. Both pre-fix defects - arguments rewritten to "{}" and
// the result stringified to "[object Object]" - were observed on the
// recorded capture this row guards against.

type RequestItem = {
  readonly type?: unknown
  readonly name?: unknown
  readonly call_id?: unknown
  readonly arguments?: unknown
  readonly output?: unknown
}

function isItemObject(item: unknown): item is RequestItem {
  return item !== null && typeof item === "object"
}

function firstLine(text: string): string {
  const line = text.split("\n")[0]
  return line ?? ""
}

function outputAsText(output: unknown): string {
  return typeof output === "string" ? output : (JSON.stringify(output) ?? "")
}

function verbatimQuote(text: string): string {
  return text
    .split("\n")
    .slice(0, 20)
    .map((line) => `  | ${line}`)
    .join("\n")
}

function jsonOrNull(text: string): { parsed: boolean; value: unknown } {
  try {
    return { parsed: true, value: JSON.parse(text) as unknown }
  } catch {
    // unparseable arguments cannot be the object the model sent
    return { parsed: false, value: undefined }
  }
}

export const checkContextFidelity: LiveCheck = async (ctx) => {
  const scenarioC: LiveScenarioRun | undefined = ctx.manifest.scenarios.c
  if (scenarioC === undefined) {
    const outcome = fail(
      "manifest carries no scenario c",
      "L-27 PASS/FAIL evidence: the manifest carries no scenario c, so the request after the scenario C tool call cannot be read.\n",
    )
    writeEvidenceFile(ctx, "L-27", outcome.evidence)
    return outcome
  }
  const bodies: unknown[] = []
  let malformedLines = 0
  for (const line of readRequestBodies(scenarioC.requestsFile)) {
    try {
      bodies.push(JSON.parse(line) as unknown)
    } catch {
      // malformed capture lines stay in the evidence count instead of crashing
      malformedLines += 1
    }
  }
  let call: RequestItem | undefined
  let output: RequestItem | undefined
  for (const body of bodies) {
    const input = (body as { input?: unknown } | null)?.input
    if (!Array.isArray(input)) continue
    const items = input.filter(isItemObject)
    const foundCall = items.find((item) => item.type === "function_call" && item.name === "shell")
    if (foundCall === undefined) continue
    call = foundCall
    output = items.find((item) => item.type === "function_call_output" && item.call_id === foundCall.call_id)
    break
  }
  const expectedCommand = `cat ${scenarioC.directory ?? ""}/parity-file.txt`
  const argumentsText = typeof call?.arguments === "string" ? call.arguments : ""
  const outputText = output === undefined ? "" : outputAsText(output.output)
  const guardLine = firstLine(readGuardMessage())
  const parsed = jsonOrNull(argumentsText)
  const argumentsFaithful =
    parsed.parsed &&
    parsed.value !== null &&
    typeof parsed.value === "object" &&
    !Array.isArray(parsed.value) &&
    JSON.stringify(parsed.value) === JSON.stringify({ command: expectedCommand })
  const outputFaithful =
    output !== undefined && !outputText.includes("[object Object]") && outputText.includes(guardLine)
  const evidence = [
    `L-27 PASS/FAIL: the request after the scenario C shell call carries the arguments and the result verbatim.`,
    `scenario C sessionID: ${scenarioC.sessionID}`,
    `requests file: ${scenarioC.requestsFile}`,
    `malformed capture lines skipped: ${malformedLines}`,
    `expected command (from the manifest directory): ${JSON.stringify(expectedCommand)}`,
    `captured function_call arguments (verbatim): ${argumentsText}`,
    `captured arguments parse to { command: expectedCommand }: ${argumentsFaithful}`,
    `function_call_output present for the same call_id: ${output !== undefined}`,
    `captured function_call_output (first 20 lines, verbatim):`,
    verbatimQuote(outputText),
    `guard message source read: ${guardLine === "" ? "UNREADABLE" : "read"}`,
    `output contains the guard message first line: ${outputText.includes(guardLine)}`,
    `output contains "[object Object]": ${outputText.includes("[object Object]")}`,
    "",
  ].join("\n")
  let outcome: LiveCheckOutcome
  if (call === undefined) {
    outcome = fail("no shell function_call in the captured request", evidence)
  } else if (!argumentsFaithful) {
    outcome = fail("arguments rewritten", evidence)
  } else if (!outputFaithful) {
    outcome = fail("output unfaithful", evidence)
  } else {
    outcome = pass(
      "the request after the shell call carries the arguments it sent and the guard veto result verbatim",
      evidence,
    )
  }
  writeEvidenceFile(ctx, "L-27", outcome.evidence)
  return outcome
}
