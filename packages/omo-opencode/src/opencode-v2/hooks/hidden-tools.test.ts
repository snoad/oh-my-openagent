import { describe, expect, it } from "bun:test"

import { globToolPatternMatches, requestToolFilterOf, type RequestToolFilterEvent } from "./hidden-tools"
import { v1NameToV2ToolNames } from "./tool-name-aliases"
import { EMPTY_PLAN, type RegistrationPlan } from "../registration/registration-plan"

// Unit tests for the request-level tool hiding: the V1 glob
// matching over tool names, the global false entries deleted for every
// agent, the agent's own false entries deleted only for that agent, and an
// absent plan leaving the request untouched.

function planWith(
  tools: Record<string, boolean>,
  agentKey: string,
  agentTools: Record<string, boolean>,
): RegistrationPlan {
  return {
    ...EMPTY_PLAN,
    tools,
    agents: { added: { [agentKey]: { tools: agentTools } }, modified: {}, removed: [] },
  }
}

function eventOf(agent: string, names: readonly string[]): RequestToolFilterEvent {
  const tools: Record<string, unknown> = {}
  for (const name of names) tools[name] = { description: "d", input: {} }
  return { agent, tools }
}

describe("globToolPatternMatches", () => {
  it("#given V1 style patterns #when matched against tool names #then the wildcard and single-char semantics hold", () => {
    // given / when / then
    expect(globToolPatternMatches("task_*", "task_create")).toBe(true)
    expect(globToolPatternMatches("task_*", "task")).toBe(false)
    expect(globToolPatternMatches("task_*", "task_create_update")).toBe(true)
    expect(globToolPatternMatches("teammate", "teammate")).toBe(true)
    expect(globToolPatternMatches("teammate", "team")).toBe(false)
    expect(globToolPatternMatches("tool?", "tools")).toBe(true)
    expect(globToolPatternMatches("tool?", "toolss")).toBe(false)
    expect(globToolPatternMatches("grep.app_*", "grep.app_probe")).toBe(true)
  })
})

describe("v1NameToV2ToolNames", () => {
  it("#given the derived expansion table #when read #then every hidden V1 spelling carries its own name and the aliased V2 tools", () => {
    // given / when
    const expansions = v1NameToV2ToolNames()

    // then
    expect(expansions.get("edit")).toEqual(["edit", "patch"])
    expect(expansions.get("write")).toEqual(["patch", "write"])
    expect(expansions.get("apply_patch")).toEqual(["apply_patch", "patch"])
    expect(expansions.get("task")).toEqual(["subagent", "task"])
    expect(expansions.get("bash")).toEqual(["bash", "shell"])
  })

  it("#given names with no alias expansion #when read #then no entry exists and the returned map is a fresh copy", () => {
    // given / when
    const expansions = v1NameToV2ToolNames()

    // then
    expect(expansions.get("grep")).toBeUndefined()
    expect(expansions.get("task_*")).toBeUndefined()
    expansions.set("probe", ["probe"])
    expect(v1NameToV2ToolNames().has("probe")).toBe(false)
  })
})

describe("requestToolFilterOf", () => {
  it("#given global false entries #when the filter runs #then the hidden names are deleted for every agent", () => {
    // given
    const plan = planWith({ "grep_app_*": false, teammate: false }, "Sisyphus - ultraworker", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["grep_app_search", "teammate", "grep", "task"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools).sort()).toEqual(["grep", "task"])
  })

  it("#given an agent entry with its own false entries #when the filter runs for that agent #then only that agent loses them", () => {
    // given
    const plan = planWith({}, "Sisyphus - ultraworker", { internal_probe: false })
    const filter = requestToolFilterOf(() => plan)

    // when
    const own = eventOf("sisyphus", ["internal_probe", "grep"])
    filter(own)
    const other = eventOf("build", ["internal_probe", "grep"])
    filter(other)

    // then
    expect(Object.keys(own.tools)).toEqual(["grep"])
    expect(Object.keys(other.tools).sort()).toEqual(["grep", "internal_probe"])
  })

  it("#given no plan yet #when the filter runs #then the request stays untouched", () => {
    // given
    const filter = requestToolFilterOf(() => undefined)
    const event = eventOf("build", ["grep", "task_create"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools).sort()).toEqual(["grep", "task_create"])
  })

  it("#given a plan whose tools map carries true entries #when the filter runs #then nothing is deleted", () => {
    // given
    const plan = planWith({ skill: true }, "sisyphus", { grep: true })
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("sisyphus", ["skill", "grep"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools).sort()).toEqual(["grep", "skill"])
  })

  it("#given a hidden V1 edit entry #when the filter runs #then the OpenCode 2 patch tool is removed", () => {
    // given
    const plan = planWith({ edit: false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["patch", "grep"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools)).toEqual(["grep"])
  })

  it("#given a hidden apply_patch entry #when the filter runs #then the OpenCode 2 patch tool is removed", () => {
    // given
    const plan = planWith({ apply_patch: false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["patch", "read"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools)).toEqual(["read"])
  })

  it("#given a hidden write entry #when the filter runs #then the OpenCode 2 patch tool is removed", () => {
    // given
    const plan = planWith({ write: false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["patch", "read"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools)).toEqual(["read"])
  })

  it("#given a hidden task entry #when the filter runs #then the OpenCode 2 subagent tool is removed", () => {
    // given
    const plan = planWith({ task: false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["subagent", "grep"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools)).toEqual(["grep"])
  })

  it("#given a hidden bash entry #when the filter runs #then the OpenCode 2 shell tool is removed", () => {
    // given
    const plan = planWith({ bash: false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["shell", "grep"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools)).toEqual(["grep"])
  })

  it("#given a glob task_* entry #when the filter runs #then the OpenCode 2 subagent tool survives the unexpanded pattern", () => {
    // given
    const plan = planWith({ "task_*": false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["task_create", "task_update", "subagent"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools)).toEqual(["subagent"])
  })

  it("#given a hidden grep entry #when the filter runs #then the exact OpenCode 2 grep tool is still removed", () => {
    // given
    const plan = planWith({ grep: false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["grep", "read"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools)).toEqual(["read"])
  })

  it("#given an empty and an unknown hidden entry #when the filter runs #then nothing throws and nothing over-matches", () => {
    // given
    const plan = planWith({ "": false, no_such_v1_tool: false }, "sisyphus", {})
    const filter = requestToolFilterOf(() => plan)
    const event = eventOf("build", ["grep", "patch"])

    // when
    filter(event)

    // then
    expect(Object.keys(event.tools).sort()).toEqual(["grep", "patch"])
  })
})
