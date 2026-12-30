import { describe, expect, it } from "bun:test"

import type { Hooks } from "@opencode-ai/plugin"
import { fixtureEvent, fireContextHook } from "./adapt-context-hook.test-support"

// The adapter guard contract: a rejecting engine handler degrades to one
// logged warning and the transform chain continues, so the context hook
// never aborts the model request it feeds.

describe("registerContextHookAdapter", () => {
  it("keeps the request alive when the system transform handler rejects", async () => {
    // given
    const event = fixtureEvent()
    const systemBefore = structuredClone(event.system)
    event.options = {}
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    const engine: Hooks = {
      "experimental.chat.system.transform": async () => {
        throw new Error("system boom")
      },
      "experimental.chat.messages.transform": async (_input, output) => {
        output.messages = output.messages.slice(0, 1)
      },
      "chat.params": async (_input, output) => {
        output.options.reasoningEffort = "high"
      },
    }
    try {
      // when
      await fireContextHook(event, engine)

      // then
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("[v2-context-hook] experimental.chat.system.transform failed for session")
      expect(warnings[0]).toContain(event.sessionID)
      expect(warnings[0]).toContain("system boom")
      expect(event.system).toEqual(systemBefore)
      expect(event.messages.map((message) => message.role)).toEqual(["user"])
      expect(event.options).toEqual({ reasoningEffort: "high" })
    } finally {
      console.warn = originalWarn
    }
  })

  it("keeps the request alive when the messages transform handler rejects", async () => {
    // given
    const event = fixtureEvent()
    event.system = [{ type: "text", text: "intro" }]
    event.options = {}
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...values: unknown[]) => {
      warnings.push(values.map((value) => String(value)).join(" "))
    }
    const engine: Hooks = {
      "experimental.chat.system.transform": async (_input, output) => {
        output.system = ["intro-v2"]
      },
      "experimental.chat.messages.transform": async () => {
        throw new Error("messages boom")
      },
      "chat.params": async (_input, output) => {
        output.temperature = 0.4
      },
    }
    try {
      // when
      await fireContextHook(event, engine)

      // then
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("[v2-context-hook] experimental.chat.messages.transform failed for session")
      expect(warnings[0]).toContain("messages boom")
      expect(event.system).toEqual([{ type: "text", text: "intro-v2" }])
      expect(event.options).toEqual({ temperature: 0.4 })
    } finally {
      console.warn = originalWarn
    }
  })
})
