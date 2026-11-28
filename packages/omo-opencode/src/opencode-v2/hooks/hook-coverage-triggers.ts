import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import hookContextFixture from "../parity/fixtures/host-2.4.1/hook-context-b.json"
import { createFakeV2SideEffects, type FakeV2SideEffects } from "../parity/fake-v2-side-effects"
import type { FakeV2Context } from "../parity/fake-v2-context"
import { LANDED_WAVES } from "../parity/lan"
import { getOpenCodeVersion, setVersionCache } from "../../shared/opencode-version"
import { V2_HOOK_COVERAGE_LEDGER, type HookInvocationRecorder } from "./hook-coverage"
import type { V2HookContextEvent } from "./context-message-codec"
import type { V2ToolExecuteAfterEvent, V2ToolExecuteBeforeEvent } from "./adapt-tool-hooks"

// Wave-4 trigger helpers for the hook coverage suite. The trigger set drives
// the real adapters (tool hooks, context hook, prompt hook) over the hermetic
// ctx; the recorder observable stays inside hook-coverage.test.ts.

// One macrotask boundary: drains the fire-and-forget adapter registrations'
// microtask chains so the trigger pushes find their subscribers live.
export async function flushAsync(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

export function landedCoverageKeys(): readonly string[] {
  return V2_HOOK_COVERAGE_LEDGER.filter(
    (entry) => entry.status === "reachable" && (entry.coverageWave ?? 0) <= LANDED_WAVES,
  ).map((entry) => entry.key)
}

// Waits on the recorder as the observable signal of the async trigger
// chains, bounded by an explicit timeout that names the still-missing keys.
export async function waitUntilLandedCoverage(recorder: HookInvocationRecorder, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const missing = landedCoverageKeys().filter((key) => !recorder.invoked(key))
    if (missing.length === 0) return
    if (Date.now() >= deadline) {
      throw new Error(`waited ${String(timeoutMs)}ms for hook coverage, still missing: ${missing.join(",")}`)
    }
    await flushAsync()
  }
}

// directory-agents-injector auto-disables whenever a detected opencode binary
// is at least 1.1.37 (native AGENTS.md injection); the hermetic V2 world has
// no V1 host binary, so the detection is pinned to absent for the test and
// restored afterwards.
export function pinOpenCodeVersionAbsent(): () => void {
  const previous = getOpenCodeVersion()
  setVersionCache(null)
  return () => setVersionCache(previous)
}

export type CoverageSideEffects = {
  readonly sideEffects: FakeV2SideEffects
  readonly dispose: () => void
}

// The config the engine composes hooks from: every config-gated wave-4 key
// needs its flag on at createHooks time. The team registry base dir moves to
// a throwaway temp directory so enabling team mode never touches ~/.omo.
export function createCoverageSideEffects(): CoverageSideEffects {
  const teamBaseDir = mkdtempSync(join(tmpdir(), "omo-v2-coverage-teams-"))
  return {
    sideEffects: createFakeV2SideEffects({
      configOverrides: {
        team_mode: { enabled: true, base_dir: teamBaseDir },
        monitor: { enabled: true },
        goal: { enabled: true },
        model_fallback: true,
        experimental: { preemptive_compaction: true },
        tmux: { enabled: true },
      },
    }),
    dispose: () => rmSync(teamBaseDir, { recursive: true, force: true }),
  }
}

type FixturePart = Record<string, unknown>
type FixtureMessage = { id?: string; role?: string; content: FixturePart[] }
type FixtureContextPayload = {
  sessionID: string
  agent: string
  model: { id: string; providerID: string }
  system: FixturePart[]
  messages: FixtureMessage[]
  options: FixturePart
  tools: Record<string, unknown>
}

const fixturePayloads: FixtureContextPayload[] = (hookContextFixture as { context: FixtureContextPayload[] }).context
const FIXTURE_PAYLOAD_INDEX = 1

// The recorded 2.4.1 request payload the context hook adapter transforms.
export function fixtureContextEvent(): V2HookContextEvent {
  const payload = fixturePayloads[FIXTURE_PAYLOAD_INDEX]
  if (payload === undefined) throw new Error("fixture payload 1 missing from hook-context-b.json")
  return structuredClone(payload) as V2HookContextEvent
}

function bashBeforeEvent(sessionID: string): V2ToolExecuteBeforeEvent {
  return {
    tool: "shell",
    codemode: false,
    sessionID,
    agent: "build",
    messageID: "msg_wave4",
    id: "call_wave4_before",
    input: { command: "echo wave-4" },
  }
}

function readAfterEvent(sessionID: string): V2ToolExecuteAfterEvent {
  return {
    ...bashBeforeEvent(sessionID),
    tool: "read",
    id: "call_wave4_after",
    input: { path: "/tmp/fake-v2/read.txt" },
    status: "completed",
    result: { content: [{ type: "text", text: "wave-4 read body" }] },
  }
}

// The wave-4 adapter trigger set, in surface order: the guarded bash call
// (execute.before), the completed read call (execute.after) and the recorded
// request payload (context -> system/messages/params transforms). The
// prompt-admission fire lives in the test file: the raw-prompt route audit
// scans every non-test source file, so this helper stays prompt-free.
export async function fireWave4Triggers(ctx: FakeV2Context, sessionID: string): Promise<void> {
  await ctx.__fire("tool", "execute.before", bashBeforeEvent(sessionID))
  await ctx.__fire("tool", "execute.after", readAfterEvent(sessionID))
  const contextEvent = fixtureContextEvent()
  await ctx.session.create({ id: contextEvent.sessionID })
  await ctx.__fire("session", "context", contextEvent)
}
