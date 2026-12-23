// Request-level tool hiding. A V1
// tools-map entry with value false removes the tool from every affected
// agent's model request; on OpenCode 2 a deny permission rule keeps the tool
// listed, so the context hook deletes the hidden entries from
// event.tools (the 2.4.1 SessionContext.tools map) before the request
// transforms run. The V1 names can be glob patterns ("task_*"), which the V2
// permission actions cannot express (LIM-15), so the matcher implements the
// V1 wildcard matching over the request tool names here. Global false
// entries apply to every agent; an agent entry's own false entries apply when
// the request's agent id matches the plan agent's canonical id.

import { canonicalAgentKey } from "../registration/agent-v1-to-v2"
import { isGlobToolPattern } from "../registration/permissions"
import type { RegistrationPlan } from "../registration/registration-plan"
import { v1NameToV2ToolNames } from "./tool-name-aliases"

export type RequestToolFilterEvent = {
  readonly agent: string
  readonly tools: Record<string, unknown>
}

export function globToolPatternMatches(pattern: string, name: string): boolean {
  if (!isGlobToolPattern(pattern)) return pattern === name
  const source = [...pattern]
    .map((char) => {
      if (char === "*") return "[\\s\\S]*"
      if (char === "?") return "[\\s\\S]"
      return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    })
    .join("")
  return new RegExp(`^${source}$`).test(name)
}

function falseEntriesOf(tools: Readonly<Record<string, boolean>> | undefined): readonly string[] {
  if (tools === undefined) return []
  return Object.entries(tools)
    .filter(([, value]) => value === false)
    .map(([name]) => name)
}

function hiddenNamesForAgent(plan: RegistrationPlan | undefined, agent: string): readonly string[] {
  if (plan === undefined) return []
  const hidden = new Set<string>()
  for (const name of falseEntriesOf(plan.tools)) hidden.add(name)
  for (const [key, entry] of [...Object.entries(plan.agents.added), ...Object.entries(plan.agents.modified)]) {
    if (canonicalAgentKey(key) !== agent && key !== agent) continue
    for (const name of falseEntriesOf(entry.tools)) hidden.add(name)
  }
  return [...hidden]
}

// A hidden V1 entry matches a request tool name when the name matches the
// pattern directly (glob semantics for patterns, equality for names) or when
// the entry is an exact V1 name whose alias expansion carries the request
// tool: hiding edit, write or apply_patch removes the OpenCode 2 patch tool,
// hiding task removes subagent, hiding bash removes shell. Glob patterns
// never expand, so task_* keeps matching only the plugin tools (task_create,
// task_update), never subagent.
function hidesRequestTool(
  pattern: string,
  name: string,
  aliasHides: ReadonlyMap<string, readonly string[]>,
): boolean {
  if (globToolPatternMatches(pattern, name)) return true
  if (isGlobToolPattern(pattern)) return false
  return aliasHides.get(pattern)?.includes(name) ?? false
}

export function requestToolFilterOf(
  getPlan: () => RegistrationPlan | undefined,
): (event: RequestToolFilterEvent) => void {
  const aliasHides = v1NameToV2ToolNames()
  return (event) => {
    const hidden = hiddenNamesForAgent(getPlan(), event.agent)
    for (const name of Object.keys(event.tools)) {
      if (hidden.some((pattern) => hidesRequestTool(pattern, name, aliasHides))) delete event.tools[name]
    }
  }
}
