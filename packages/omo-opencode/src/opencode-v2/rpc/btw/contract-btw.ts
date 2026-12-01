import type { Rpc } from "@opencode/plugin"

// The omo-btw RPC contract between the OpenCode 2 server part and TUI part
// (plan task 39, GAP-9 btw-side transport). The server half registers it with
// ctx.rpc.register next to the btw engine; the TUI part resolves it through
// context.client.rpc(omoBtwContract) and acts through it (create the side
// session with the btw metadata, prompt the queued question, abort, remove).
// Session observation never crosses this channel: the TUI reads the pinned
// ctx.data cache. No server-to-caller events are needed (events: {}).

export type OmoBtwCreateInput = {
  readonly title: string
  readonly agent?: string
  readonly model?: { readonly providerID: string; readonly id: string }
  readonly metadata: Record<string, unknown>
}

export type OmoBtwCreateOutput = { readonly id: string; readonly title: string }
export type OmoBtwSessionInput = { readonly sessionID: string }
export type OmoBtwPromptInput = { readonly sessionID: string; readonly text: string }
export type OmoBtwPromptOutput = { readonly delivered: boolean }
export type OmoBtwAbortOutput = { readonly interrupted: boolean }
export type OmoBtwRemoveOutput = { readonly deleted: boolean }

const OMO_BTW_RPC_ID = "omo-btw"

const BTW_UNAVAILABLE_ERROR = {
  type: "object",
  properties: { message: { type: "string" } },
  required: ["message"],
  additionalProperties: false,
}

const SESSION_ID_INPUT_SCHEMA = {
  type: "object",
  required: ["sessionID"],
  properties: { sessionID: { type: "string" } },
  additionalProperties: false,
}

export const omoBtwContract = {
  id: OMO_BTW_RPC_ID,
  methods: {
    create: {
      input: {
        type: "object",
        required: ["title", "metadata"],
        properties: {
          title: { type: "string" },
          agent: { type: "string" },
          model: {
            type: "object",
            required: ["providerID", "id"],
            properties: { providerID: { type: "string" }, id: { type: "string" } },
            additionalProperties: false,
          },
          metadata: { type: "object" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        required: ["id", "title"],
        properties: { id: { type: "string" }, title: { type: "string" } },
        additionalProperties: false,
      },
      errors: { unavailable: BTW_UNAVAILABLE_ERROR },
    },
    prompt: {
      input: {
        type: "object",
        required: ["sessionID", "text"],
        properties: { sessionID: { type: "string" }, text: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        required: ["delivered"],
        properties: { delivered: { type: "boolean" } },
        additionalProperties: false,
      },
      errors: { unavailable: BTW_UNAVAILABLE_ERROR },
    },
    abort: {
      input: SESSION_ID_INPUT_SCHEMA,
      output: {
        type: "object",
        required: ["interrupted"],
        properties: { interrupted: { type: "boolean" } },
        additionalProperties: false,
      },
      errors: { unavailable: BTW_UNAVAILABLE_ERROR },
    },
    remove: {
      input: SESSION_ID_INPUT_SCHEMA,
      output: {
        type: "object",
        required: ["deleted"],
        properties: { deleted: { type: "boolean" } },
        additionalProperties: false,
      },
      errors: { unavailable: BTW_UNAVAILABLE_ERROR },
    },
  },
  events: {},
} satisfies Rpc.PortableDefinition

export type OmoBtwContract = typeof omoBtwContract
