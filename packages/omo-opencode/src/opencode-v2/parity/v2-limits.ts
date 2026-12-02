import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { IsRow } from "./rows"
import { lim11TodoSubstrateCheck, lim15PermissionProjectionCheck, lim21UnsupportedEntryCheck } from "./v2-limits-checks"
import {
  lim12CompactionCarryCheck,
  lim18AutoUpdateInertCheck,
  lim19CodemodePassthroughCheck,
  lim5SummarizeModelCheck,
  lim7PerInstanceLocationCheck,
  lim8QuestionAskCheck,
  vl1LinuxOnlyCheck,
} from "./v2-limits-close-checks"
import { lim3Limit } from "./v2-limits-lim3-check"
import { lim6RunGuardCheck } from "./v2-limits-lim6-check"
import { lim9Limit } from "./v2-limits-lim9-check"

export type V2Limit = {
  id: string
  status: "candidate" | "confirmed"
  is: IsRow[]
  reason: string
  apiEvidence?: string
  // repo-relative file#L<start>[-L<end>] resolved from the repository root: a verification limit's (VL-*) evidence, about the automation, not a host API
  ciEvidence?: string
  gracefulCheck?: () => void | Promise<void>
}

// LAW (opencode-v2-compat plan, task 5): a limit id NOT seeded here may never
// be added. A newly discovered gap is stop-and-report BLOCKED, not a new limit.
// Task 43 closes the ledger: each entry is removed when its wave reached parity
// or set to confirmed with apiEvidence resolvable from
// node_modules/@opencode/plugin/dist (the schema declarations cited through
// the pinned plugin package's own dependencies) plus a passing gracefulCheck.
// Every limit maps to IS-13 (the ledger IS that owns the limit path) next to
// the natural IS of its capability.
export const V2_LIMITS: V2Limit[] = [
  lim3Limit,
  {
    id: "LIM-4",
    status: "confirmed",
    is: ["IS-9", "IS-13"],
    reason:
      "TUI raw key interception and pixel-level parity: V1 intercepted renderer._internalKeyInput keypress plus renderer.stdin data bytes and keymap.intercept raw/key sequences and registered {key,cmd} binding layers (features/btw-side/tui-keymap.ts:70-114), and the inline enter interception read the prompt draft (tui-keymap.ts:185-197); the pinned 2.4.1 TUI context offers only reactive keymap layers with commands carrying bind/palette/slash (tui/context.d.ts Keymap.layer, L343-420), no raw-key seam, no key consumption, no clearPendingSequence, no prompt-content accessor and no foreign dialog-open accessor, so the btw port drives commands through one keymap layer, replaces the inline enter interception with the btw slash command, always returns false so the host continues the dispatch, tracks only its own dialog state and claims pixel parity is out of scope (task 39)",
    apiEvidence: "tui/context.d.ts#L343-420",
    gracefulCheck: () => {
      const packageJsonPath = Bun.resolveSync("@opencode/plugin/package.json", import.meta.dir)
      const contextDeclaration = readFileSync(join(packageJsonPath, "..", "dist", "tui", "context.d.ts"), "utf8")
      if (!contextDeclaration.includes("layer(factory: () => KeymapLayer)")) {
        throw new Error("LIM-4: the pinned TUI context does not declare the reactive keymap layer seam")
      }
      for (const absent of ["_internalKeyInput", "intercept(", "clearPendingSequence"]) {
        if (contextDeclaration.includes(absent))
          throw new Error(`LIM-4: the pinned TUI context unexpectedly declares ${absent}`)
      }
    },
  },
  {
    id: "LIM-5",
    status: "confirmed",
    is: ["IS-8", "IS-13"],
    reason:
      "V1 session.summarize semantics: the session domain exposes compact only and the compact input names no model, so the V1 summarize-model selection is not expressible; the shim routes summarize to the session's own model (task 12, client/session-methods.ts)",
    apiEvidence: "promise/session.d.ts#L214",
    gracefulCheck: lim5SummarizeModelCheck,
  },
  {
    id: "LIM-6",
    status: "confirmed",
    is: ["IS-10", "IS-13"],
    reason:
      "omo run on an OpenCode 2 host: the V1 SDK session/event surface omo run drives has no OpenCode 2 counterpart, so omo run refuses with one clear message naming opencode run and a non-zero exit before any config load or server start (task 42; live refusal evidence EV/task-42/run-guard.txt)",
    apiEvidence: "promise/session.d.ts#L214",
    gracefulCheck: lim6RunGuardCheck,
  },
  {
    id: "LIM-7",
    status: "confirmed",
    is: ["IS-5", "IS-17", "IS-13"],
    reason:
      "plugin config resolved per plugin instance location: the host creates one plugin instance per location (one setup per ctx.location), so startup migrations and config reads key on the instance directory (plan task 13, D-9)",
    apiEvidence: "promise/plugin.d.ts#L28",
    gracefulCheck: lim7PerInstanceLocationCheck,
  },
  {
    id: "LIM-8",
    status: "confirmed",
    is: ["IS-3", "IS-13"],
    reason:
      "interactive ask of question tools: the pinned tool context adds only signal and progress and the schema Tool.Context declares no ask member, so 2.4.1 passes no ask channel and the tool codec keeps ask absent (registration/tool-codec.ts)",
    apiEvidence: "promise/tool.d.ts#L9-L18",
    gracefulCheck: lim8QuestionAskCheck,
  },
  lim9Limit,
  {
    id: "LIM-11",
    status: "confirmed",
    is: ["IS-8", "IS-13"],
    reason: "todos live in plugin session metadata, so host todo surfaces do not show them (task 29)",
    apiEvidence: "promise/session.d.ts#L214",
    gracefulCheck: lim11TodoSubstrateCheck,
  },
  {
    id: "LIM-12",
    status: "confirmed",
    is: ["IS-4", "IS-13"],
    reason:
      "compaction context injection: on the live host the compaction hook fires before the plugin compaction.started capture (EV/task-32/live-run-13 serve.out order), so the captured context cannot ride the hook's event.system; capture, restore and autocontinue still run (task 19, live row L-25)",
    apiEvidence: "promise/session.d.ts#L51-L54",
    gracefulCheck: lim12CompactionCarryCheck,
  },
  {
    id: "LIM-13",
    status: "confirmed",
    is: ["IS-2", "IS-13"],
    reason:
      "agent list order: the host lists agents in insertion order (default agent first, then the pre-existing host agents, plugin registrations interleaved by editor update re-insertion), so GET /api/agent order never equals the V1 baseline order; the L-03 order assertion holds the reduced guarantee (default agent leads, omo ids in canonical order, host ids keep their before-capture relative order) instead (live evidence 20261127 task-28/live: captured order sisyphus,build,general,explore,compaction,title,summary,plan,hephaestus,prometheus,atlas,librarian,metis,momus,multimodal-looker,oracle,sisyphus-junior). apiEvidence: promise/agent.d.ts L5-L11 declares the AgentEditor surface list/get/default/update/remove only; update on a missing id inserts at the end and there is no reorder or insert-at operation, so a registration cannot impose the V1 list order without removing and re-adding host agents (evidence attached by task 24)",
    apiEvidence: "promise/agent.d.ts#L5-L11",
    gracefulCheck: () => {
      if (!existsSync(`${import.meta.dir}/fixtures/v1-baseline/agents.json`)) {
        throw new Error("LIM-13: the reduced order guarantee is defined against the v1-baseline agents fixture")
      }
    },
  },
  {
    id: "LIM-18",
    status: "confirmed",
    is: ["IS-4", "IS-13"],
    reason:
      "the auto-update-checker hook is inert on OpenCode 2: the host updates version-following plugins itself and offers the plugin no update surface (list only), so the runtime wraps the config chain to force-disable the hook (plan task 13, D-9; hooks/hook-coverage.ts)",
    apiEvidence: "promise/plugin.d.ts#L49",
    gracefulCheck: lim18AutoUpdateInertCheck,
  },
  {
    id: "LIM-19",
    status: "confirmed",
    is: ["IS-4", "IS-13"],
    reason:
      "Code Mode tool calls: a call with codemode true passes through under the OpenCode 2 name, so the name-keyed V1 guards do nothing for it; the codemode alias table stays empty until a host naming is captured (task 15)",
    apiEvidence: "promise/tool.d.ts#L35-L62",
    gracefulCheck: lim19CodemodePassthroughCheck,
  },
  {
    id: "LIM-15",
    status: "confirmed",
    is: ["IS-2", "IS-13"],
    reason: "V1 glob tool rules: literal action strings have no pattern match; the context hook hides them (task 27)",
    apiEvidence: "../../../@opencode/schema/dist/agent.d.ts#L115-L119",
    gracefulCheck: lim15PermissionProjectionCheck,
  },
  {
    id: "LIM-21",
    status: "confirmed",
    is: ["IS-5", "IS-13"],
    reason:
      "V1 provider model entries the OpenCode 2 model schema cannot express: the V1 per-model cost object and the per-model provider.npm override have no OpenCode 2 model-info counterpart, so catalog entries register without them and entries that carry none of the expressible fields (name, limit, modalities, tool_call, temperature, options, headers) are skipped with one log line naming the entry (task 28)",
    apiEvidence: "../../../@opencode/schema/dist/model.d.ts#L507-L539",
    gracefulCheck: lim21UnsupportedEntryCheck,
  },
  {
    id: "LIM-22",
    status: "confirmed",
    is: ["IS-4", "IS-13"],
    reason:
      "the OpenCode 2 host reserves the tool NAME edit: a plugin tool named edit is accepted into the editor but never listed in the model request and execution answers 'No tool named \"edit\" is currently available' (offline probe plugin 20261127: the same union/null-heavy args schema under another name registers, lists and executes, so the schema is not the factor). Live-only reservation: the hermetic H-REG edit-family rows keep proving the codec and the transform against the fixture-backed fake ctx. The plugin keeps the V1 name (it does not rename the tool and does not shadow patch); live row L-04 reports edit as covered by this limit",
    apiEvidence: "promise/tool.d.ts#L28-L50",
    gracefulCheck: () => {
      if (!existsSync(`${import.meta.dir}/fixtures/v1-baseline/tools.json`)) {
        throw new Error("LIM-22: the covered edit entry is defined against the v1-baseline tools fixture")
      }
    },
  },
  {
    id: "LIM-23",
    status: "confirmed",
    is: ["IS-5", "IS-13"],
    reason:
      "the system bytes of the hidden host built-ins compaction, summary and title are host-owned: the plugin preserves them (the name_only replay path never writes system), so the live prompts carry the 2.4.1 host's own bytes while the V1 baseline carries the V1 host's own bytes. Captured 20261127 (before+after, task-24-25/live L-03.txt): 6 diff lines, exactly those agents' system bytes; every agent whose prompt the pipeline produces matches the regenerated baseline byte-for-byte minus the per-process model-core ref. Live row L-03 names this limit for each native hidden row instead of printing the diff",
    apiEvidence: "promise/agent.d.ts#L12-L16",
    gracefulCheck: () => {
      const prompts = `${import.meta.dir}/fixtures/v1-baseline/agent-prompts.json`
      if (!existsSync(prompts)) throw new Error("LIM-23: the captured host prompt bytes are missing")
      const captured = JSON.parse(readFileSync(prompts, "utf8")) as Record<string, unknown>
      for (const id of ["compaction", "summary", "title"]) {
        if (typeof captured[id] !== "string") throw new Error(`LIM-23: no captured host bytes for ${id}`)
      }
    },
  },
  {
    id: "VL-1",
    status: "confirmed",
    is: ["IS-14", "IS-13"],
    reason:
      "live OpenCode 2 parity is automated on Linux only: the parity workflow runs one ubuntu job and the sandbox driver needs tmux and a headless host, so macOS and Windows run the hermetic rows only and live parity there is manual QA with the same scripts (IS-14; task 41 workflow)",
    ciEvidence: ".github/workflows/opencode-v2-parity.yml#L32-L34",
    gracefulCheck: vl1LinuxOnlyCheck,
  },
]
