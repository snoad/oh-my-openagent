/// <reference types="bun-types" />

import { describe, expect, it } from "bun:test"

import {
  checkOpencode2Host,
  gatherOpencode2HostReport,
  OPENCODE2_CHECK_ID,
  OPENCODE2_CHECK_NAME,
  OPENCODE2_FLOOR_LABEL,
  pluginListedFromCliOutput,
  type Opencode2CheckDeps,
  type Opencode2CommandRunner,
  type Opencode2RunnerOutcome,
} from "./doctor-opencode2"

interface RecordedCall {
  readonly command: readonly string[]
  readonly timeoutMs: number
}

function createFakeRunner(
  versionOutcome: Opencode2RunnerOutcome,
  pluginOutcome: Opencode2RunnerOutcome,
): { runner: Opencode2CommandRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const runner: Opencode2CommandRunner = async (command, timeoutMs) => {
    calls.push({ command, timeoutMs })
    return command.includes("plugin") ? pluginOutcome : versionOutcome
  }
  return { runner, calls }
}

const FAKE_BINARY = "/tmp/fake-bin/opencode"
const TIMEOUT_MS = 4321

function versionOutcomeOf(stdout: string, exitCode = 0, timedOut = false): Opencode2RunnerOutcome {
  return { stdout, exitCode, timedOut }
}

function depsOf(
  versionOutcome: Opencode2RunnerOutcome,
  pluginOutcome: Opencode2RunnerOutcome,
  overrides?: { binaryPath?: string | null },
): { deps: Opencode2CheckDeps; calls: RecordedCall[] } {
  const fake = createFakeRunner(versionOutcome, pluginOutcome)
  return {
    deps: {
      runner: fake.runner,
      timeoutMs: TIMEOUT_MS,
      binaryPath: overrides && "binaryPath" in overrides ? overrides.binaryPath : FAKE_BINARY,
    },
    calls: fake.calls,
  }
}

const LISTED_PLUGIN_OUTPUT = "plugins:\n  - oh-my-openagent@5.1.0 (local)\n  - opencode.websearch (builtin)\n"
const UNRELATED_PLUGIN_OUTPUT = "plugins:\n  - opencode.websearch (builtin)\n"

describe("gatherOpencode2HostReport", () => {
  it("#given an injected 1.19.4 host #when the report is gathered #then generation is 1.x with no floor or plugin check", async () => {
    // given
    const { deps, calls } = depsOf(versionOutcomeOf("1.19.4\n"), versionOutcomeOf("unused"))

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.generation).toBe("1.x")
    expect(report.version).toBe("1.19.4")
    expect(report.floorStatus).toBe("not-applicable")
    expect(report.pluginStatus).toBe("not-applicable")
    expect(report.minimumVersion).toBe(OPENCODE2_FLOOR_LABEL)
    expect(report.minimumVersion).toBe("2.4")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.command).toEqual([FAKE_BINARY, "--version"])
  })

  it("#given an injected 2.4.1 host listing the plugin #when the report is gathered #then generation is 2.x with floor ok and plugin listed", async () => {
    // given
    const { deps, calls } = depsOf(versionOutcomeOf("2.4.1\n"), versionOutcomeOf(LISTED_PLUGIN_OUTPUT))

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.generation).toBe("2.x")
    expect(report.version).toBe("2.4.1")
    expect(report.floorStatus).toBe("ok")
    expect(report.pluginStatus).toBe("listed")
    expect(calls).toHaveLength(2)
    expect(calls[1]?.command).toEqual([FAKE_BINARY, "plugin", "list"])
  })

  it("#given an injected 2.3.9 host #when the report is gathered #then the floor status is below-floor naming the minimum 2.4", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("2.3.9\n"), versionOutcomeOf(UNRELATED_PLUGIN_OUTPUT))

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.generation).toBe("2.x")
    expect(report.version).toBe("2.3.9")
    expect(report.floorStatus).toBe("below-floor")
    expect(report.minimumVersion).toBe("2.4")
    expect(report.pluginStatus).toBe("missing")
  })

  it("#given a failing version command #when the report is gathered #then a clear unavailable status is reported instead of throwing", async () => {
    // given
    const { deps, calls } = depsOf(versionOutcomeOf("boom", 1), versionOutcomeOf("unused"))

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.generation).toBe("unknown")
    expect(report.version).toBe(null)
    expect(report.floorStatus).toBe("version-unavailable")
    expect(report.pluginStatus).toBe("not-applicable")
    expect(calls).toHaveLength(1)
  })

  it("#given a timed out version command #when the report is gathered #then the version is unavailable", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("", 1, true), versionOutcomeOf("unused"))

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.version).toBe(null)
    expect(report.floorStatus).toBe("version-unavailable")
  })

  it("#given unparseable version output #when the report is gathered #then the version is unavailable", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("not-a-version\n"), versionOutcomeOf("unused"))

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.version).toBe(null)
    expect(report.floorStatus).toBe("version-unavailable")
  })

  it("#given a 2.x host whose plugin list command fails #when the report is gathered #then the floor is ok and the plugin status is unknown", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("2.4.1\n"), versionOutcomeOf("plugin list failed", 1))

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.floorStatus).toBe("ok")
    expect(report.pluginStatus).toBe("unknown")
  })

  it("#given no binary path #when the report is gathered #then the version is unavailable with zero runner calls", async () => {
    // given
    const { deps, calls } = depsOf(versionOutcomeOf("1.19.4\n"), versionOutcomeOf("unused"), { binaryPath: null })

    // when
    const report = await gatherOpencode2HostReport(deps)

    // then
    expect(report.floorStatus).toBe("version-unavailable")
    expect(report.pluginStatus).toBe("not-applicable")
    expect(calls).toHaveLength(0)
  })

  it("#given injected timeouts #when the host commands run #then the configured timeout is passed to every runner call", async () => {
    // given
    const { deps, calls } = depsOf(versionOutcomeOf("2.4.1\n"), versionOutcomeOf(LISTED_PLUGIN_OUTPUT))

    // when
    await gatherOpencode2HostReport(deps)

    // then
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) {
      expect(call.timeoutMs).toBe(TIMEOUT_MS)
    }
  })
})

describe("pluginListedFromCliOutput", () => {
  it("#given a line naming the plugin package #when the output is parsed #then the plugin counts as listed", () => {
    expect(pluginListedFromCliOutput(LISTED_PLUGIN_OUTPUT)).toBe(true)
  })

  it("#given a line naming the legacy plugin package #when the output is parsed #then the plugin counts as listed", () => {
    expect(pluginListedFromCliOutput("oh-my-opencode  5.1.0")).toBe(true)
  })

  it("#given unrelated plugin output #when the output is parsed #then the plugin counts as missing", () => {
    expect(pluginListedFromCliOutput(UNRELATED_PLUGIN_OUTPUT)).toBe(false)
    expect(pluginListedFromCliOutput("")).toBe(false)
  })
})

describe("checkOpencode2Host", () => {
  it("#given the happy 2.4.1 injected host #when the doctor check runs #then the status is pass with no issues", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("2.4.1\n"), versionOutcomeOf(LISTED_PLUGIN_OUTPUT))

    // when
    const result = await checkOpencode2Host(deps)

    // then
    expect(result.name).toBe(OPENCODE2_CHECK_NAME)
    expect(result.status).toBe("pass")
    expect(result.issues).toHaveLength(0)
  })

  it("#given an injected 1.19.4 host #when the doctor check runs #then the status is pass with no issues", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("1.19.4\n"), versionOutcomeOf("unused"))

    // when
    const result = await checkOpencode2Host(deps)

    // then
    expect(result.status).toBe("pass")
    expect(result.issues).toHaveLength(0)
  })

  it("#given the injected 2.3.9 host #when the doctor check runs #then the status is warn with one warning issue", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("2.3.9\n"), versionOutcomeOf(UNRELATED_PLUGIN_OUTPUT))

    // when
    const result = await checkOpencode2Host(deps)

    // then
    expect(result.status).toBe("warn")
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]?.severity).toBe("warning")
  })

  it("#given a 2.4.1 host missing the plugin entry #when the doctor check runs #then the status is warn with one warning issue", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("2.4.1\n"), versionOutcomeOf(UNRELATED_PLUGIN_OUTPUT))

    // when
    const result = await checkOpencode2Host(deps)

    // then
    expect(result.status).toBe("warn")
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]?.severity).toBe("warning")
  })

  it("#given a failing version command #when the doctor check runs #then the status is warn instead of throwing", async () => {
    // given
    const { deps } = depsOf(versionOutcomeOf("boom", 1), versionOutcomeOf("unused"))

    // when
    const result = await checkOpencode2Host(deps)

    // then
    expect(result.status).toBe("warn")
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]?.severity).toBe("warning")
  })
})

describe("opencode2-host registration", () => {
  it("#given all doctor check definitions #when searched by the opencode2-host id #then the entry routes to the V2 check", async () => {
    // given
    const { getAllCheckDefinitions } = await import("../../cli/doctor/checks/index")

    // when
    const definition = getAllCheckDefinitions().find((check) => check.id === OPENCODE2_CHECK_ID)

    // then
    expect(definition?.name).toBe(OPENCODE2_CHECK_NAME)
    expect(definition?.check).toBe(checkOpencode2Host)
  })
})
