import { expect } from "./bun-test-shim"

import { createFakeV2Context, type FakeV2Context } from "./fake-v2-context"
import { createFakeV2SideEffects } from "./fake-v2-side-effects"
import { startV2Runtime } from "../runtime/start-v2-runtime"
import { resetV2ProcessStateForTesting } from "../runtime/v2-runtime-deps"
import type { V2HookContextEvent, V2HookMessage } from "../hooks/context-message-codec"
import type { V2Runtime } from "../runtime/stop-v2-runtime"

// Check bodies of the H-HOOK fidelity rows (MEDIA-ROUNDTRIP,
// PROVIDER-RESULT), registered in rows-h-hook-context.ts. These fire the
// recorded context hook event through the full runtime boot - the registered
// context hook adapter, the codec chain and the live V1 engine transforms -
// so the assertions pin post-pipeline state, not a hand-built passthrough
// engine's (the sibling hook unit tests own that half).

type Booted = { readonly ctx: FakeV2Context; readonly runtime: V2Runtime }

async function bootRuntime(): Promise<Booted> {
  resetV2ProcessStateForTesting()
  const ctx = createFakeV2Context()
  const runtime = await startV2Runtime(ctx, { sideEffects: createFakeV2SideEffects() })
  return { ctx, runtime }
}

function contextEvent(sessionID: string, messages: V2HookContextEvent["messages"]): V2HookContextEvent {
  return {
    sessionID,
    agent: "sisyphus",
    model: { id: "gpt-fake", providerID: "openai" },
    system: [],
    messages,
    options: {},
    tools: {},
  }
}

function messageOf(event: V2HookContextEvent, id: string): V2HookMessage {
  const matches = event.messages.filter((message) => message.id === id)
  expect(matches.length, `message ${id} survives the round trip exactly once`).toBe(1)
  const message = matches[0]
  if (message === undefined) throw new Error(`message ${id} missing after the round trip`)
  return message
}

const BASE64_MEDIA_PART = { type: "media", media: { source: { type: "base64", data: "aGk=", mediaType: "image/png" } } }
const URL_MEDIA_PART = {
  type: "media",
  media: { source: { type: "url", url: "file:///tmp/shot.png", mediaType: "image/png" } },
}

async function checkMediaRoundtrip(): Promise<void> {
  const booted = await bootRuntime()
  try {
    await booted.ctx.session.create({ id: "ses_media_rt" })
    const event = contextEvent("ses_media_rt", [
      {
        id: "msg_media_rt",
        role: "user",
        content: [
          structuredClone(BASE64_MEDIA_PART),
          structuredClone(URL_MEDIA_PART),
          { type: "text", text: "describe both images" },
        ],
      },
    ])
    await booted.ctx.__fire("session", "context", event)
    const user = messageOf(event, "msg_media_rt")
    expect(user.role, "the user message keeps its role").toBe("user")
    expect(user.content, "both media parts survive the round trip, text normalized first").toEqual([
      { type: "text", text: "describe both images" },
      BASE64_MEDIA_PART,
      URL_MEDIA_PART,
    ])
  } finally {
    await booted.runtime.stop()
  }
}

const PROVIDER_RESULT = {
  type: "content",
  value: [
    { type: "text", text: "frame" },
    { type: "file", mime: "image/png", name: "frame.png", uri: "data:image/png;base64,QUFB" },
  ],
}

async function checkProviderResult(): Promise<void> {
  const booted = await bootRuntime()
  try {
    await booted.ctx.session.create({ id: "ses_provider_rt" })
    const event = contextEvent("ses_provider_rt", [
      { id: "msg_user_rt", role: "user", content: [{ type: "text", text: "show the frame" }] },
      {
        id: "msg_asst_rt",
        role: "assistant",
        content: [
          {
            type: "tool-call",
            id: "call_pe",
            name: "web_read",
            input: { url: "https://example.invalid/frame.png" },
            providerExecuted: true,
          },
          { type: "tool-result", id: "call_pe", name: "web_read", result: structuredClone(PROVIDER_RESULT) },
        ],
      },
    ])
    await booted.ctx.__fire("session", "context", event)
    const assistant = messageOf(event, "msg_asst_rt")
    expect(assistant.role, "the assistant message keeps its role").toBe("assistant")
    // The real engine's tool-pair validator settles the pending executed call
    // (its state maps to a non-terminal V1 pending part), which empties the
    // arguments mirror; the providerExecuted flag and the verbatim inline
    // result are the fidelity claims this row pins.
    expect(assistant.content, "the provider-executed pair survives the round trip").toEqual([
      { type: "tool-call", id: "call_pe", name: "web_read", input: {}, providerExecuted: true },
      { type: "tool-result", id: "call_pe", name: "web_read", result: PROVIDER_RESULT },
    ])
  } finally {
    await booted.runtime.stop()
  }
}

export { checkMediaRoundtrip, checkProviderResult }
