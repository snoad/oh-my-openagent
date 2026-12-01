import { fail, pass, readText, type LiveCheck, type LiveCheckContext } from "./live-check-context"

// Live check L-14 (plan task 35): a plugin reload runs cleanup and the MCP
// child-process count returns to its baseline. The driver captures the
// server's lsp-tools-mcp stdio children before the reload trigger and again
// after the reload settled (the post-reload scenarios give the reconnects
// time); this check asserts both captures exist, the baseline is non-vacuous
// and the count returned to it exactly.

function childCountOf(capture: string): number | undefined {
  const line = readText(capture)
    .split("\n")
    .find((candidate) => candidate.startsWith("mcp_children:"))
  if (line === undefined) return undefined
  const parsed = Number.parseInt(line.slice("mcp_children:".length).trim(), 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

export const checkProcessBaseline: LiveCheck = async (ctx) => {
  const baseline = ctx.manifest.processBaseline
  if (baseline === undefined) {
    return fail("manifest carries no processBaseline captures", "L-14 FAIL: manifest has no processBaseline entry.\n")
  }
  const beforeCount = childCountOf(baseline.beforeFile)
  const afterCount = childCountOf(baseline.afterFile)
  const before = readText(baseline.beforeFile)
  const after = readText(baseline.afterFile)
  const ok = beforeCount !== undefined && afterCount !== undefined && beforeCount > 0 && afterCount === beforeCount
  const evidence = [
    `L-14 ${ok ? "PASS" : "FAIL"}: MCP child-process count returned to its baseline across the plugin reload.`,
    `baseline capture: ${baseline.beforeFile} (${before.length} bytes)`,
    `after-reload capture: ${baseline.afterFile} (${after.length} bytes)`,
    `MCP children before the reload: ${beforeCount === undefined ? "missing" : String(beforeCount)} (want >= 1)`,
    `MCP children after the reload: ${afterCount === undefined ? "missing" : String(afterCount)}`,
    "",
  ].join("\n")
  if (beforeCount === undefined)
    return fail(`the baseline capture ${baseline.beforeFile} is missing or malformed`, evidence)
  if (beforeCount === 0)
    return fail("the baseline captured zero MCP children, so the reload assertion would be vacuous", evidence)
  if (afterCount === undefined)
    return fail(`the after-reload capture ${baseline.afterFile} is missing or malformed`, evidence)
  if (afterCount > beforeCount)
    return fail(
      `the reload leaked MCP child processes: ${String(afterCount)} children remain for a baseline of ${String(beforeCount)}`,
      evidence,
    )
  if (afterCount < beforeCount)
    return fail(
      `the reload lost MCP child processes: ${String(afterCount)} children remain for a baseline of ${String(beforeCount)}`,
      evidence,
    )
  return pass(
    "the plugin reload ran cleanup and the MCP child-process count returned to its baseline exactly",
    evidence,
  )
}
