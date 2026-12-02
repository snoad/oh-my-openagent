import { PLUGIN_NAME, LEGACY_PLUGIN_NAME, PUBLISHED_PACKAGE_NAME } from "../../shared/plugin-identity"
import { extractSemverFromOutput, findOpenCodeBinary } from "../../cli/doctor/checks/system-binary"
import { spawnWithTimeout } from "../../cli/doctor/framework/spawn-with-timeout"
import type { CheckResult, DoctorIssue } from "../../cli/doctor/framework/types"
import { OPENCODE_V2_MIN_VERSION } from "../startup-notice"
import { parseHostVersion } from "../version-guard"

export type Opencode2Generation = "1.x" | "2.x" | "unknown"

export type Opencode2FloorStatus = "ok" | "below-floor" | "not-applicable" | "version-unavailable"

export type Opencode2PluginStatus = "listed" | "missing" | "not-applicable" | "unknown"

export interface Opencode2RunnerOutcome {
  readonly stdout: string
  readonly exitCode: number
  readonly timedOut: boolean
}

export type Opencode2CommandRunner = (command: readonly string[], timeoutMs: number) => Promise<Opencode2RunnerOutcome>

export interface Opencode2CheckDeps {
  readonly runner: Opencode2CommandRunner
  readonly timeoutMs: number
  readonly binaryPath: string | null
}

export interface Opencode2HostReport {
  readonly generation: Opencode2Generation
  readonly version: string | null
  readonly floorStatus: Opencode2FloorStatus
  readonly minimumVersion: string
  readonly pluginStatus: Opencode2PluginStatus
}

export const OPENCODE2_CHECK_ID = "opencode2-host"
export const OPENCODE2_CHECK_NAME = "OpenCode 2 Host"

const DEFAULT_TIMEOUT_MS = 10_000
const FLOOR_LABEL = OPENCODE_V2_MIN_VERSION.split(".").slice(0, 2).join(".")
export const OPENCODE2_FLOOR_LABEL = FLOOR_LABEL
const OMO_PLUGIN_LIST_NAMES = [PLUGIN_NAME, LEGACY_PLUGIN_NAME]
const UNAVAILABLE_RUNNER_OUTCOME: Opencode2RunnerOutcome = { stdout: "", exitCode: 1, timedOut: false }

export function pluginListedFromCliOutput(output: string): boolean {
  const haystack = output.toLowerCase()
  return OMO_PLUGIN_LIST_NAMES.some((name) => haystack.includes(name))
}

function generationOf(version: string): Opencode2Generation {
  const major = Number(version.slice(0, version.indexOf(".")))
  if (major === 1) return "1.x"
  if (major === 2) return "2.x"
  return "unknown"
}

function isFailedOutcome(outcome: Opencode2RunnerOutcome): boolean {
  return outcome.timedOut || outcome.exitCode !== 0
}

async function runHostCommand(deps: Opencode2CheckDeps, args: readonly string[]): Promise<Opencode2RunnerOutcome> {
  if (deps.binaryPath === null) return UNAVAILABLE_RUNNER_OUTCOME
  try {
    return await deps.runner([deps.binaryPath, ...args], deps.timeoutMs)
  } catch {
    return UNAVAILABLE_RUNNER_OUTCOME
  }
}

export async function gatherOpencode2HostReport(deps: Opencode2CheckDeps): Promise<Opencode2HostReport> {
  const versionOutcome = await runHostCommand(deps, ["--version"])
  const version = isFailedOutcome(versionOutcome) ? null : extractSemverFromOutput(versionOutcome.stdout)
  if (version === null) {
    return {
      generation: "unknown",
      version: null,
      floorStatus: "version-unavailable",
      minimumVersion: FLOOR_LABEL,
      pluginStatus: "not-applicable",
    }
  }

  const generation = generationOf(version)
  if (generation !== "2.x") {
    return {
      generation,
      version,
      floorStatus: "not-applicable",
      minimumVersion: FLOOR_LABEL,
      pluginStatus: "not-applicable",
    }
  }

  const support = parseHostVersion({ version })
  const floorStatus: Opencode2FloorStatus = support.ok ? "ok" : "below-floor"
  const pluginOutcome = await runHostCommand(deps, ["plugin", "list"])
  const pluginStatus: Opencode2PluginStatus = isFailedOutcome(pluginOutcome)
    ? "unknown"
    : pluginListedFromCliOutput(pluginOutcome.stdout)
      ? "listed"
      : "missing"
  return { generation, version, floorStatus, minimumVersion: FLOOR_LABEL, pluginStatus }
}

function issueOf(severity: DoctorIssue["severity"], title: string, description: string, fix: string): DoctorIssue {
  return { title, description, fix, severity, affects: ["doctor"] }
}

function floorDetail(report: Opencode2HostReport): string {
  if (report.floorStatus === "ok") return `OpenCode 2 floor ${report.minimumVersion}: met`
  if (report.floorStatus === "below-floor") return `OpenCode 2 floor ${report.minimumVersion}: below floor`
  if (report.floorStatus === "version-unavailable") return `OpenCode 2 floor ${report.minimumVersion}: unknown`
  return `OpenCode 2 floor ${report.minimumVersion}: not applicable (${report.generation} host)`
}

async function resolveOpencode2CheckDeps(deps?: Opencode2CheckDeps): Promise<Opencode2CheckDeps> {
  if (deps) return deps
  const binary = await findOpenCodeBinary()
  return {
    runner: async (command, timeoutMs) => {
      try {
        const outcome = await spawnWithTimeout([...command], { stdout: "pipe", stderr: "pipe" }, timeoutMs)
        return { stdout: outcome.stdout, exitCode: outcome.exitCode, timedOut: outcome.timedOut }
      } catch {
        return UNAVAILABLE_RUNNER_OUTCOME
      }
    },
    timeoutMs: DEFAULT_TIMEOUT_MS,
    binaryPath: binary?.path ?? null,
  }
}

export async function checkOpencode2Host(deps?: Opencode2CheckDeps): Promise<CheckResult> {
  const resolved = await resolveOpencode2CheckDeps(deps)
  const report = await gatherOpencode2HostReport(resolved)
  const issues: DoctorIssue[] = []
  if (report.floorStatus === "version-unavailable") {
    issues.push(
      issueOf(
        "warning",
        "OpenCode version unavailable",
        `The version of the installed opencode binary could not be read, so the host generation is unknown.`,
        "Make sure the opencode binary is installed and runnable, then rerun doctor",
      ),
    )
  }
  if (report.floorStatus === "below-floor") {
    issues.push(
      issueOf(
        "warning",
        "OpenCode 2 host below the supported floor",
        `Detected OpenCode ${report.version}; OpenCode ${report.minimumVersion} or a newer 2.x release is required.`,
        `Update OpenCode to ${report.minimumVersion} or newer`,
      ),
    )
  }
  if (report.floorStatus === "ok" && report.pluginStatus === "missing") {
    issues.push(
      issueOf(
        "warning",
        "Plugin not listed on the OpenCode 2 host",
        `opencode plugin list does not list ${PLUGIN_NAME} or ${LEGACY_PLUGIN_NAME}.`,
        `Run: bunx ${PUBLISHED_PACKAGE_NAME} install`,
      ),
    )
  }
  if (report.pluginStatus === "unknown") {
    issues.push(
      issueOf(
        "warning",
        "OpenCode plugin list unavailable",
        "The opencode plugin list command failed, so the plugin state on this host is unknown.",
        "Check that the opencode binary supports plugin list, then rerun doctor",
      ),
    )
  }
  return {
    name: OPENCODE2_CHECK_NAME,
    status: issues.length > 0 ? "warn" : "pass",
    message:
      issues.length > 0
        ? `${issues.length} OpenCode 2 host warning(s) detected`
        : `OpenCode ${report.generation} host ${report.version ?? "version unknown"}; plugin ${report.pluginStatus}`,
    details: [
      `Generation: ${report.generation}`,
      `Version: ${report.version ?? "unavailable"}`,
      floorDetail(report),
      `Plugin listed by opencode plugin list: ${report.pluginStatus}`,
    ],
    issues,
  }
}
