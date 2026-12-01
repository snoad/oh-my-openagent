/// <reference types="bun-types" />

import { describe, expect, it } from "bun:test"

import {
  OPENCODE2_RUN_EXIT_CODE,
  guardRunAgainstOpencode2,
  opencode2RunGuardMessage,
  type Opencode2HostGuardDeps,
} from "./opencode2-host-guard"

function fakeDeps(version: string | null, writes: string[]): Opencode2HostGuardDeps {
  return {
    findBinary: async () => (version === null ? null : { binary: "opencode", path: "/tmp/fake-host/opencode" }),
    getVersion: async () => version,
    write: (message: string) => {
      writes.push(message)
    },
  }
}

describe("guardRunAgainstOpencode2", () => {
  it("#given an injected 2.x host #when guarding #then blocks with one guidance message and a non-zero exit code", async () => {
    // given
    const writes: string[] = []

    // when
    const decision = await guardRunAgainstOpencode2(fakeDeps("2.4.1", writes))

    // then
    expect(decision.action, "a 2.x host blocks omo run").toBe("block")
    if (decision.action !== "block") return
    expect(decision.exitCode, "blocked run exits non-zero").toBe(OPENCODE2_RUN_EXIT_CODE)
    expect(decision.exitCode, "blocked run exit code is not zero").not.toBe(0)
    expect(decision.version, "blocked decision carries the host version").toBe("2.4.1")
    expect(writes.length, "exactly one message is printed").toBe(1)
    expect(writes[0], "the message names the omo run command").toContain("omo run")
    expect(writes[0], "the message names the OpenCode 2 alternative command").toContain("opencode run")
    expect(writes[0], "the message carries the detected version").toContain("2.4.1")
  })

  it("#given a 1.x host #when guarding #then allows the run without printing", async () => {
    // given
    const writes: string[] = []

    // when
    const decision = await guardRunAgainstOpencode2(fakeDeps("1.19.4", writes))

    // then
    expect(decision.action, "a 1.x host is allowed").toBe("allow")
    expect(writes.length, "no message for a 1.x host").toBe(0)
  })

  it("#given no opencode binary on the machine #when guarding #then allows the run to proceed to its own error", async () => {
    // given
    const writes: string[] = []

    // when
    const decision = await guardRunAgainstOpencode2(fakeDeps(null, writes))

    // then
    expect(decision.action, "a missing binary does not block (V1 behavior preserved)").toBe("allow")
    expect(writes.length, "no message when the binary is missing").toBe(0)
  })

  it("#given a version probe that fails or times out #when guarding #then allows the run without blocking a 1.x host", async () => {
    // given
    const writes: string[] = []
    const deps: Opencode2HostGuardDeps = {
      findBinary: async () => ({ binary: "opencode", path: "/tmp/fake-host/opencode" }),
      getVersion: async () => null,
      write: (message: string) => {
        writes.push(message)
      },
    }

    // when
    const decision = await guardRunAgainstOpencode2(deps)

    // then
    expect(decision.action, "an unreadable version does not block").toBe("allow")
    expect(writes.length, "no message when the version is unreadable").toBe(0)
  })

  it("#given a 3.x host #when guarding #then the guard stays scoped to 2.x and allows the run", async () => {
    // given
    const writes: string[] = []

    // when
    const decision = await guardRunAgainstOpencode2(fakeDeps("3.0.0", writes))

    // then
    expect(decision.action, "a 3.x host is outside the guard scope").toBe("allow")
    expect(writes.length, "no message for a 3.x host").toBe(0)
  })

  it("#given the message builder #when formatting #then one single line carries both command names and the version", () => {
    // given / when
    const message = opencode2RunGuardMessage("2.4.1")

    // then
    expect(message.includes("\n"), "the message is one line").toBe(false)
    expect(message, "names omo run").toContain("omo run")
    expect(message, "names opencode run").toContain("opencode run")
    expect(message, "carries the version").toContain("2.4.1")
  })
})
