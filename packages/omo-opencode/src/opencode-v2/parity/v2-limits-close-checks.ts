import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

import { createFakeV2SideEffects } from "./fake-v2-side-effects"
import { createRuntimeDeps } from "../runtime/v2-runtime-deps"
import type { V2ListedPlugin } from "../runtime/v2-plugin-identity"
import { toV1ToolNameForCall, V2_CODEMODE_TOOL_NAME_ALIASES } from "../hooks/tool-name-aliases"

// The graceful checks of the wave-6 ledger close (opencode-v2-compat plan,
// task 43): one check per confirmed entry whose evidence anchors on the pinned
// declarations, the real runtime deps or the parity CI workflow. LIM-3,
// LIM-6, LIM-9 and the wave-3 checks live in their own sibling modules;
// v2-limits.ts holds the ledger entries and cites this module's checks.

function pluginDistPath(relativePath: string): string {
  const packageJsonPath = createRequire(import.meta.url).resolve("@opencode/plugin/package.json")
  return join(packageJsonPath, "..", "dist", relativePath)
}

function schemaDeclarationPath(name: string): string {
  const packageJsonPath = createRequire(import.meta.url).resolve("@opencode/plugin/package.json")
  return join(packageJsonPath, "..", "..", "schema", "dist", `${name}.d.ts`)
}

function clientDeclarationPath(name: string): string {
  const packageJsonPath = createRequire(import.meta.url).resolve("@opencode/plugin/package.json")
  return join(packageJsonPath, "..", "..", "client", "dist", name)
}

const REPO_ROOT = `${import.meta.dir}/../../../../..`

// LIM-5 (task 12 shim, session-methods.ts): the session domain exposes
// compact, never summarize, and the client compact input cannot name a model,
// so the V1 summarize-model selection is not expressible on 2.4.1.
export function lim5SummarizeModelCheck(): void {
  const domain = readFileSync(pluginDistPath("promise/session.d.ts"), "utf8")
  if (!domain.includes('Pick<SessionApi, "list" | "create" | "get"')) throw new Error("LIM-5: evidence moved")
  if (!domain.includes('"compact"')) throw new Error("LIM-5: the session domain lost compact")
  if (domain.includes("summarize")) throw new Error("LIM-5: the session domain grew a summarize accessor")
  const clientTypes = readFileSync(clientDeclarationPath("promise/generated/types.d.ts"), "utf8")
  const start = clientTypes.indexOf("export type SessionCompactInput")
  const end = clientTypes.indexOf("};", start)
  const input = clientTypes.slice(start, end)
  if (!input.includes("sessionID")) throw new Error("LIM-5: the compact input lost sessionID")
  if (input.includes("providerID") || input.includes("modelID")) {
    throw new Error("LIM-5: the compact input grew a model selection field")
  }
}

// LIM-7 (plan task 13, D-9): the host creates one plugin instance per
// location, so the plugin config resolves per instance location; the pinned
// Context carries the instance location next to the per-instance setup.
export function lim7PerInstanceLocationCheck(): void {
  const context = readFileSync(pluginDistPath("promise/plugin.d.ts"), "utf8")
  if (!context.includes("readonly location: Location.Info")) {
    throw new Error("LIM-7: the cited plugin Context location declaration moved")
  }
  if (!context.includes("setup: (context: Context)")) {
    throw new Error("LIM-7: the per-instance setup signature moved")
  }
}

// LIM-8 (registration/tool-codec.ts): the V1 tool ask channel has no
// OpenCode 2 counterpart - the pinned ToolContext adds only signal and
// progress, and the schema Tool.Context declares no ask member.
export function lim8QuestionAskCheck(): void {
  const toolDomain = readFileSync(pluginDistPath("promise/tool.d.ts"), "utf8")
  if (!toolDomain.includes("readonly signal: AbortSignal")) {
    throw new Error("LIM-8: the cited ToolContext signal declaration moved")
  }
  const contextBlock = toolDomain.slice(
    toolDomain.indexOf("export interface ToolContext"),
    toolDomain.indexOf("export type Info"),
  )
  if (/\bask\??\s*:/.test(contextBlock)) throw new Error("LIM-8: the ToolContext grew an ask channel")
  const schema = readFileSync(schemaDeclarationPath("tool"), "utf8")
  const schemaBlock = schema.slice(
    schema.indexOf("export interface Context"),
    schema.indexOf("export interface Namespace"),
  )
  if (/\bask\??\s*:/.test(schemaBlock)) throw new Error("LIM-8: the schema Tool.Context grew an ask member")
}

// LIM-12 (live row L-25, task 32): on the live host the compaction hook fires
// before the plugin's compaction.started capture (serve.out order), so the
// captured context cannot ride event.system; the pinned compaction hook still
// carries the mutable system seam with the never-set result.
export function lim12CompactionCarryCheck(): void {
  const domain = readFileSync(pluginDistPath("promise/session.d.ts"), "utf8")
  if (!domain.includes("readonly compaction: SessionCompaction")) {
    throw new Error("LIM-12: the cited compaction hook declaration moved")
  }
  if (!domain.includes("export interface SessionCompaction extends SessionContext")) {
    throw new Error("LIM-12: the compaction hook input no longer extends the request context")
  }
  if (!domain.includes("result?: SessionCompactionResult")) {
    throw new Error("LIM-12: the compaction result escape hatch moved")
  }
}

const ONE_OMO_SOURCE: readonly V2ListedPlugin[] = [
  { id: "oh-my-openagent", source: { type: "local", path: "/tmp/fake-v2" } },
  { id: "opencode.websearch", source: { type: "builtin" } },
]

// LIM-18 (plan task 13, D-9; hooks/hook-coverage.ts): the runtime wraps the
// config chain so auto-update-checker is always disabled on OpenCode 2, where
// the host updates version-following plugins itself and offers the plugin no
// update surface (list only).
export function lim18AutoUpdateInertCheck(): void {
  const domain = readFileSync(pluginDistPath("promise/plugin.d.ts"), "utf8")
  if (!domain.includes('readonly plugin: Pick<PluginApi, "list">')) {
    throw new Error("LIM-18: the plugin surface grew beyond the host-owned list")
  }
  const withUserDisabled = createRuntimeDeps(
    {},
    { pluginList: ONE_OMO_SOURCE, sideEffects: createFakeV2SideEffects({ disabledHooks: ["comment-checker"] }) },
  ).loadConfigChain("/tmp/fake-v2")
  if (!withUserDisabled.valid) throw new Error("LIM-18: the wrapped config chain stopped validating")
  if (!(withUserDisabled.config.disabled_hooks ?? []).includes("auto-update-checker")) {
    throw new Error("LIM-18: auto-update-checker is not force-disabled beside a user disabled hook")
  }
  const withoutUserDisabled = createRuntimeDeps(
    {},
    { pluginList: ONE_OMO_SOURCE, sideEffects: createFakeV2SideEffects() },
  ).loadConfigChain("/tmp/fake-v2")
  if (!(withoutUserDisabled.config.disabled_hooks ?? []).includes("auto-update-checker")) {
    throw new Error("LIM-18: auto-update-checker is not force-disabled on a default config")
  }
}

// LIM-19 (plan task 15; hooks/tool-name-aliases.ts): a Code Mode call arrives
// with codemode true and passes through under the OpenCode 2 name, so the
// name-keyed V1 guards do nothing for it; the pinned hook events carry the
// codemode flag on both sides.
export function lim19CodemodePassthroughCheck(): void {
  const domain = readFileSync(pluginDistPath("promise/tool.d.ts"), "utf8")
  const hooksBlock = domain.slice(
    domain.indexOf("export interface ToolHooks"),
    domain.indexOf("export interface ToolDomain"),
  )
  if ((hooksBlock.match(/codemode: boolean/g) ?? []).length !== 2) {
    throw new Error("LIM-19: the pinned tool hooks no longer flag codemode on both events")
  }
  if (toV1ToolNameForCall("shell", true) !== "shell") {
    throw new Error("LIM-19: a Code Mode shell call must pass through under the host name")
  }
  if (toV1ToolNameForCall("read", true) !== "read") {
    throw new Error("LIM-19: a Code Mode read call must pass through under the host name")
  }
  if (Object.keys(V2_CODEMODE_TOOL_NAME_ALIASES).length !== 0) {
    throw new Error("LIM-19: the codemode alias table grew without a captured host naming")
  }
}

// VL-1 (IS-14): live OpenCode 2 parity is automated on Linux only - the parity
// workflow runs one Linux job and names no other runner, while the pinned host
// Entrypoints are the server and TUI surfaces the automation drives.
export function vl1LinuxOnlyCheck(): void {
  const workflow = readFileSync(`${REPO_ROOT}/.github/workflows/opencode-v2-parity.yml`, "utf8")
  const runnerLines = workflow.split("\n").filter((line) => line.trim().startsWith("runs-on:"))
  if (runnerLines.length === 0) throw new Error("VL-1: the parity workflow declares no runner")
  for (const line of runnerLines) {
    if (!line.includes("ubuntu-")) throw new Error(`VL-1: the parity workflow runs live parity on ${line.trim()}`)
  }
  if (/\bmacos\b|\bwindows\b/i.test(workflow)) {
    throw new Error("VL-1: the parity workflow grew a non-Linux live leg")
  }
  if (!workflow.includes("v2-parity-live.sh")) throw new Error("VL-1: the parity workflow lost the live driver")
  const host = readFileSync(pluginDistPath("host.d.ts"), "utf8")
  if (!host.includes("readonly tui?: string") || !host.includes("readonly server?: string")) {
    throw new Error("VL-1: the cited host Entrypoints surface moved")
  }
}
