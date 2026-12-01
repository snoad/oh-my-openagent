import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  guardRunAgainstOpencode2,
  OPENCODE2_RUN_EXIT_CODE,
  type Opencode2HostGuardDeps,
} from "../../cli/run/opencode2-host-guard"
import { cleanupOpenCodePluginConfigEntries } from "../../cli/cleanup-opencode-config"
import { expect } from "./bun-test-shim"

import { defineGroup, type ParityRow, type ParityRowGroupItem } from "./rows"

// Wave-6 CLI rows for IS-10 (plan task 42): the checks drive the run guard
// and the cleanup with injected inputs, so both rows stay hermetic. The
// H-CLI-DOCTOR row lives in rows-h-cli-doctor.ts.

function fakeGuardDeps(version: string | null, writes: string[]): Opencode2HostGuardDeps {
  return {
    findBinary: async () => (version === null ? null : { binary: "opencode", path: "/tmp/fake-host/opencode" }),
    getVersion: async () => version,
    write: (message: string) => {
      writes.push(message)
    },
  }
}

async function checkRunGuardRefuses2xHost(): Promise<void> {
  const blockedWrites: string[] = []
  const blocked = await guardRunAgainstOpencode2(fakeGuardDeps("2.4.1", blockedWrites))
  expect(blocked.action, "H-CLI-RUN-GUARD: a 2.x host blocks").toBe("block")
  if (blocked.action !== "block") return
  expect(blocked.exitCode, "H-CLI-RUN-GUARD: non-zero exit code").toBe(OPENCODE2_RUN_EXIT_CODE)
  expect(blockedWrites.length, "H-CLI-RUN-GUARD: exactly one message").toBe(1)
  expect(blockedWrites[0], "H-CLI-RUN-GUARD: names omo run").toContain("omo run")
  expect(blockedWrites[0], "H-CLI-RUN-GUARD: names opencode run").toContain("opencode run")

  const v1Writes: string[] = []
  const v1 = await guardRunAgainstOpencode2(fakeGuardDeps("1.19.4", v1Writes))
  expect(v1.action, "H-CLI-RUN-GUARD: a 1.x host is allowed").toBe("allow")
  expect(v1Writes.length, "H-CLI-RUN-GUARD: no message for a 1.x host").toBe(0)

  const noBinaryWrites: string[] = []
  const noBinary = await guardRunAgainstOpencode2(fakeGuardDeps(null, noBinaryWrites))
  expect(noBinary.action, "H-CLI-RUN-GUARD: a missing binary is allowed").toBe("allow")
}

function writeConfig(configDir: string, name: string, content: string): void {
  writeFileSync(join(configDir, name), content, "utf-8")
}

function checkCleanupRemovesBothConfigForms(): void {
  const configDir = mkdtempSync(join(tmpdir(), "omo-h-cli-cleanup."))
  try {
    writeConfig(
      configDir,
      "opencode.json",
      JSON.stringify({
        plugin: ["foreign/kept", "oh-my-openagent@latest"],
        plugins: { "oh-my-openagent": "./local", "other-pkg": "./y" },
      }),
    )
    writeConfig(configDir, "tui.json", JSON.stringify({ plugin: ["oh-my-openagent/tui", "kept/tui"], theme: "dark" }))
    writeConfig(
      configDir,
      "cli.json",
      JSON.stringify({ plugins: ["oh-my-openagent@latest", { package: "oh-my-opencode" }, "kept-cli"] }),
    )

    const result = cleanupOpenCodePluginConfigEntries({ configDir })

    expect(result.changed, "H-CLI-CLEANUP: both config forms carried our entries").toBe(true)
    const afterServer = JSON.parse(readFileSync(join(configDir, "opencode.json"), "utf-8")) as {
      plugin?: string[]
      plugins?: Record<string, string>
    }
    expect(afterServer.plugin, "H-CLI-CLEANUP: legacy array keeps only the foreign entry").toEqual(["foreign/kept"])
    expect(afterServer.plugins, "H-CLI-CLEANUP: plugins object keeps only the foreign key").toEqual({
      "other-pkg": "./y",
    })
    const afterTui = JSON.parse(readFileSync(join(configDir, "tui.json"), "utf-8")) as { plugin: string[] }
    expect(afterTui.plugin, "H-CLI-CLEANUP: tui.json keeps only the foreign entry").toEqual(["kept/tui"])
    const afterCli = JSON.parse(readFileSync(join(configDir, "cli.json"), "utf-8")) as { plugins: unknown[] }
    expect(afterCli.plugins, "H-CLI-CLEANUP: cli.json keeps only the foreign entry").toEqual(["kept-cli"])
    expect(result.removedFrom.length, "H-CLI-CLEANUP: every cleaned form is reported").toBe(4)
  } finally {
    rmSync(configDir, { recursive: true, force: true })
  }
}

function row(suffix: string, title: string, check: () => void | Promise<void>): ParityRowGroupItem {
  return { suffix, title, kind: "hermetic", is: ["IS-10"], wave: 6, status: "checked", check }
}

export const hCliRows: ParityRow[] = defineGroup("H-CLI", [
  row(
    "RUN-GUARD",
    "omo run refuses with a clear message on an OpenCode 2 host instead of starting a V1 server",
    checkRunGuardRefuses2xHost,
  ),
  row("CLEANUP", "cleanup removes the plugin entries from both config forms", checkCleanupRemovesBothConfigForms),
])
