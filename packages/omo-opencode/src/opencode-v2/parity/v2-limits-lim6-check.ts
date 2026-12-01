import { guardRunAgainstOpencode2, type Opencode2HostGuardDeps } from "../../cli/run/opencode2-host-guard"
import { expect } from "./bun-test-shim"

// LIM-6 graceful check (task 42): the guard refuses an OpenCode 2.x host
// with the one-line guidance and allows a 1.x host, over injected deps so
// the check stays hermetic. Lives outside v2-limits.ts for the same
// 200-line-budget reason as the other lim check modules.

function fakeDeps(version: string | null, writes: string[]): Opencode2HostGuardDeps {
  return {
    findBinary: async () => (version === null ? null : { binary: "opencode", path: "/tmp/fake-host/opencode" }),
    getVersion: async () => version,
    write: (message: string) => {
      writes.push(message)
    },
  }
}

export async function lim6RunGuardCheck(): Promise<void> {
  const blockedWrites: string[] = []
  const blocked = await guardRunAgainstOpencode2(fakeDeps("2.4.1", blockedWrites))
  expect(blocked.action, "LIM-6: a 2.x host blocks omo run").toBe("block")
  if (blocked.action !== "block") return
  expect(blocked.exitCode, "LIM-6: the block exits non-zero").not.toBe(0)
  expect(blockedWrites.length, "LIM-6: exactly one message").toBe(1)
  expect(blockedWrites[0], "LIM-6: the message names opencode run").toContain("opencode run")

  const v1Writes: string[] = []
  const v1 = await guardRunAgainstOpencode2(fakeDeps("1.19.4", v1Writes))
  expect(v1.action, "LIM-6: a 1.x host is allowed").toBe("allow")
  expect(v1Writes.length, "LIM-6: no message for a 1.x host").toBe(0)
}
