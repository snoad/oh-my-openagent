/// <reference types="bun-types" />

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "bun:test"

import { cleanupOpenCodePluginConfigEntries } from "./cleanup-opencode-config"

describe("cleanupOpenCodePluginConfigEntries", () => {
  let configDir: string

  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), "omo-cleanup-cfg."))
  })

  afterEach(() => {
    rmSync(configDir, { recursive: true, force: true })
  })

  function writeConfig(name: string, content: string): void {
    writeFileSync(join(configDir, name), content, "utf-8")
  }

  it("#given the legacy plugin array form #when cleaning #then only our entries are removed", () => {
    // given
    writeConfig(
      "opencode.json",
      JSON.stringify({
        model: "openai/gpt-fake",
        plugin: ["some-other/plugin", "oh-my-openagent@latest", "oh-my-opencode@1.2.3", "oh-my-openagent"],
      }),
    )

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "the legacy array had our entries").toBe(true)
    expect(result.removedFrom, "opencode.json is reported").toContain("opencode.json:plugin")
    const after = JSON.parse(readFileSync(join(configDir, "opencode.json"), "utf-8")) as { plugin: string[] }
    expect(after.plugin, "the foreign entry survives").toEqual(["some-other/plugin"])
    expect(after.model, "unrelated keys survive").toBe("openai/gpt-fake")
  })

  it("#given a plugins object entry for this package #when cleaning #then the object key is removed and foreign keys stay", () => {
    // given
    writeConfig(
      "opencode.json",
      JSON.stringify({
        plugin: ["foreign/kept"],
        plugins: { "oh-my-openagent": "./local", "other-pkg": "./y" },
      }),
    )

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "the plugins object had our key").toBe(true)
    expect(result.removedFrom, "the plugins form is reported").toContain("opencode.json:plugins")
    const after = JSON.parse(readFileSync(join(configDir, "opencode.json"), "utf-8")) as {
      plugin: string[]
      plugins: Record<string, string>
    }
    expect(after.plugins, "only the foreign object key survives").toEqual({ "other-pkg": "./y" })
    expect(after.plugin, "the legacy array is untouched").toEqual(["foreign/kept"])
  })

  it("#given a fully-ours plugins object #when cleaning #then the empty object key is deleted", () => {
    // given
    writeConfig("opencode.json", JSON.stringify({ plugins: { "oh-my-openagent@latest": "./local" } }))

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "the object had only our key").toBe(true)
    const after = JSON.parse(readFileSync(join(configDir, "opencode.json"), "utf-8")) as { plugins?: unknown }
    expect(after.plugins, "the empty plugins key is deleted").toBeUndefined()
  })

  it("#given an opencode.jsonc with comments #when cleaning #then our entry goes and the comments survive", () => {
    // given
    writeConfig(
      "opencode.jsonc",
      [
        "{",
        '  // the model pin comment must survive',
        '  "model": "openai/gpt-fake",',
        '  "plugin": ["oh-my-openagent@beta", "kept/other"],',
        "}",
      ].join("\n"),
    )

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "the jsonc array had our entry").toBe(true)
    const after = readFileSync(join(configDir, "opencode.jsonc"), "utf-8")
    expect(after, "the comment survives the rewrite").toContain("// the model pin comment must survive")
    expect(after, "the foreign entry survives").toContain("kept/other")
    expect(after, "our entry is gone").not.toContain("oh-my-openagent@beta")
  })

  it("#given a tui.json entry of this plugin #when cleaning #then the tui entry is removed and the theme survives", () => {
    // given
    writeConfig(
      "tui.json",
      JSON.stringify({ plugin: ["oh-my-openagent/tui", "some-other/tui"], theme: "dark" }),
    )

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "tui.json had our entry").toBe(true)
    expect(result.removedFrom, "tui.json is reported").toContain("tui.json:plugin")
    const after = JSON.parse(readFileSync(join(configDir, "tui.json"), "utf-8")) as {
      plugin: string[]
      theme: string
    }
    expect(after.plugin, "the foreign tui entry survives").toEqual(["some-other/tui"])
    expect(after.theme, "unrelated tui keys survive").toBe("dark")
  })

  it("#given a cli.json plugins entry in string and object form #when cleaning #then both our forms are removed", () => {
    // given
    writeConfig(
      "cli.json",
      JSON.stringify({
        plugins: ["oh-my-openagent@latest", { package: "oh-my-opencode" }, "foreign-cli-pkg"],
        theme: "dark",
      }),
    )

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "cli.json had our entries").toBe(true)
    expect(result.removedFrom, "cli.json is reported").toContain("cli.json:plugins")
    const after = JSON.parse(readFileSync(join(configDir, "cli.json"), "utf-8")) as {
      plugins: unknown[]
      theme: string
    }
    expect(after.plugins, "the foreign cli entry survives").toEqual(["foreign-cli-pkg"])
    expect(after.theme, "unrelated cli keys survive").toBe("dark")
  })

  it("#given a malformed config file #when cleaning #then the file is skipped unchanged and reported", () => {
    // given
    const malformed = "{bad json"
    writeConfig("opencode.json", malformed)

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "nothing was cleaned").toBe(false)
    expect(result.skipped.map((entry) => entry.file), "opencode.json is reported as skipped").toContain(
      "opencode.json",
    )
    expect(readFileSync(join(configDir, "opencode.json"), "utf-8"), "the malformed file is byte-identical").toBe(
      malformed,
    )
    expect(existsSync(join(configDir, "opencode.json.tmp")), "no temp file is left behind").toBe(false)
  })

  it("#given an empty config dir #when cleaning #then nothing changes and no file is created", () => {
    // given
    mkdirSync(configDir, { recursive: true })

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "an empty dir changes nothing").toBe(false)
    expect(result.configDir, "the result names the cleaned dir").toBe(configDir)
    expect(existsSync(join(configDir, "opencode.json")), "no opencode.json is created").toBe(false)
    expect(existsSync(join(configDir, "tui.json")), "no tui.json is created").toBe(false)
    expect(existsSync(join(configDir, "cli.json")), "no cli.json is created").toBe(false)
  })

  it("#given no foreign entries anywhere #when cleaning #then changed is false and files stay byte-identical", () => {
    // given
    const body = JSON.stringify({ plugin: ["foreign/only"], theme: "dark" })
    writeConfig("opencode.json", body)

    // when
    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    // then
    expect(result.changed, "no our-entry means no change").toBe(false)
    expect(readFileSync(join(configDir, "opencode.json"), "utf-8"), "the file is byte-identical").toBe(body)
  })
})
