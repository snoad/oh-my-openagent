import { expect } from "./bun-test-shim"

import { checkOpencode2Host, gatherOpencode2HostReport, type Opencode2CheckDeps } from "../cli/doctor-opencode2"
import { defineGroup, type ParityRow, type ParityRowGroupItem } from "./rows"

// Wave-6 H-CLI doctor rows (plan task 41): the doctor check reports the host
// generation, version, floor support and plugin state over an injected
// command runner, so the row stays hermetic. RUN-GUARD and CLEANUP remain in
// rows-h-cli.ts for task 42.

function fakeDeps(versionStdout: string, pluginStdout: string): Opencode2CheckDeps {
  return {
    runner: async (command) => ({
      stdout: command.includes("plugin") ? pluginStdout : versionStdout,
      exitCode: 0,
      timedOut: false,
    }),
    timeoutMs: 100,
    binaryPath: "/tmp/fake-v2/opencode",
  }
}

async function checkDoctorReportsHostState(): Promise<void> {
  const v2Listed = await gatherOpencode2HostReport(fakeDeps("2.4.1\n", "plugins:\n  - oh-my-openagent@5.1.0 (local)\n"))
  expect(v2Listed.generation, "2.4.1 generation").toBe("2.x")
  expect(v2Listed.floorStatus, "2.4.1 floor").toBe("ok")
  expect(v2Listed.pluginStatus, "2.4.1 plugin listed").toBe("listed")

  const v1 = await gatherOpencode2HostReport(fakeDeps("1.19.4\n", ""))
  expect(v1.generation, "1.19.4 generation").toBe("1.x")
  expect(v1.floorStatus, "1.19.4 floor skipped").toBe("not-applicable")
  expect(v1.pluginStatus, "1.19.4 plugin skipped").toBe("not-applicable")

  const belowFloor = await gatherOpencode2HostReport(fakeDeps("2.3.9\n", ""))
  expect(belowFloor.floorStatus, "2.3.9 floor").toBe("below-floor")
  expect(belowFloor.minimumVersion, "2.3.9 names the minimum").toBe("2.4")

  const noBinary = await gatherOpencode2HostReport({ ...fakeDeps("2.4.1\n", ""), binaryPath: null })
  expect(noBinary.floorStatus, "missing binary").toBe("version-unavailable")

  const mapped = await checkOpencode2Host(fakeDeps("2.4.1\n", "plugins:\n  - oh-my-openagent@5.1.0 (local)\n"))
  expect(mapped.status, "doctor status on a supported 2.x host").toBe("pass")
}

function row(suffix: string, title: string, check: () => void | Promise<void>): ParityRowGroupItem {
  return { suffix, title, kind: "hermetic", is: ["IS-10"], wave: 6, status: "checked", check }
}

export const hCliDoctorRows: ParityRow[] = defineGroup("H-CLI", [
  row(
    "DOCTOR",
    "doctor reports the OpenCode 2 host generation, version, floor support and plugin state",
    checkDoctorReportsHostState,
  ),
])
