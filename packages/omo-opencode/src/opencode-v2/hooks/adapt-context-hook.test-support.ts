import type { Hooks } from "@opencode-ai/plugin"
import hookContextFixture from "../parity/fixtures/host-2.4.1/hook-context-b.json"
import { createFakeV2Context } from "../parity/fake-v2-context"
import type { V2Runtime } from "../runtime/stop-v2-runtime"
import { registerContextHookAdapter } from "./adapt-context-hook"
import type { V2HookContextEvent } from "./context-message-codec"

// Shared test helpers for the context hook adapter suite. The owner suite
// (adapt-context-hook.test.ts) and its sibling regression files import these
// six exported names, so every context-hook test replays the same recorded
// fixture payload through the same fake-context fire path. The fixture
// payload table, the runtime stub and the part-kind renderer stay
// module-private: only the six exports are the shared surface.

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

// A single cast here: bun's type stripper miscompiles a chained
// `(x as A) as readonly T[]` assertion (probe: the expression evaluates to
// undefined), so the readonly view comes from the annotated const instead.
const fixturePayloads: FixtureContextPayload[] = (hookContextFixture as { context: FixtureContextPayload[] }).context
const FIXTURE_PAYLOAD_INDEX = 1

export function fixtureEvent(): V2HookContextEvent {
  const payload = fixturePayloads[FIXTURE_PAYLOAD_INDEX]
  if (payload === undefined) throw new Error("fixture payload 1 missing from hook-context-b.json")
  return structuredClone(payload) as V2HookContextEvent
}

function makeRuntime(engine: Hooks): V2Runtime {
  return {
    directory: "/tmp/v2-context-hook-probe",
    engine,
    tracker: { releasedDeps: new Set(), sharedHandles: [] },
    abort: new AbortController(),
    stop: () => Promise.resolve(),
    stopped: false,
  }
}

export async function fireContextHook(event: V2HookContextEvent, engine: Hooks): Promise<void> {
  const ctx = createFakeV2Context()
  registerContextHookAdapter({ ctx, runtime: makeRuntime(engine) })
  await ctx.__fire("session", "context", event)
}

// Snapshot keyed by message id; the idless tool message keys by its
// toolCallId so the comparison itself follows the fixture keying contract.
export function partsByMessageKey(event: V2HookContextEvent): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const message of event.messages) {
    const key = messageKeyOf(message)
    map.set(
      key,
      message.content.map((part) => partKindOf(part)),
    )
  }
  return map
}

export function messageKeyOf(message: FixtureMessage): string {
  if (typeof message.id === "string") return message.id
  const callIds = message.content.filter((part) => part["type"] === "tool-result").map((part) => String(part["id"]))
  return `tool:${callIds.join(",")}`
}

function partKindOf(part: FixturePart): string {
  if (part["type"] === "tool-call") return `tool-call:${String(part["id"])}`
  if (part["type"] === "tool-result") return `tool-result:${String(part["id"])}`
  if (part["type"] === "reasoning") return `reasoning:${String(part["text"])}`
  if (part["type"] === "text") return `text:${String(part["text"])}`
  return String(part["type"])
}

export function mapEqual(before: Map<string, string[]>, after: Map<string, string[]>): boolean {
  if (before.size !== after.size) return false
  for (const [key, parts] of before) {
    const other = after.get(key)
    if (other === undefined || other.join("|") !== parts.join("|")) return false
  }
  return true
}

export const FIXTURE_USER_TEXT = "Read capture-b.txt and reply with its exact content"
