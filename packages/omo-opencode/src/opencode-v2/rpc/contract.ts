import type { Rpc } from "@opencode/plugin"

import type { AgentsState, ConfigState, JobBoardState, LoopState } from "../../features/tui-sidebar/state-types"

// The omo RPC contract between the OpenCode 2 server part and TUI part (plan
// task 36 of the opencode-v2-compat plan, GAP-9 transport). The server part
// registers it with ctx.rpc.register; the TUI part has no rpc member on its
// context (pinned tui/context.d.ts:483-499) and calls the methods through its
// HTTP client (context.client.rpc). Methods only, no events: the pinned
// server registration exposes events.emit (promise/rpc.d.ts:12-16), but the
// pinned @opencode/client API is not installed in this repository, so a
// client-side event subscription cannot be verified from the pinned
// declarations; the TUI stays on the 1s poll
// (features/tui-sidebar/constants.ts POLL_INTERVAL_MS) until they are.

export type OmoToastVariant = "info" | "success" | "warning" | "error"

export type OmoToastInput = {
  readonly title?: string
  readonly message: string
  readonly variant: OmoToastVariant
  readonly duration?: number
}

export type OmoToastRecord = { readonly id: string } & OmoToastInput

// The roster sections the V1 sidebar derives (src/tui.ts readView), served
// verbatim so the TUI side renders the same state types.
export type OmoStateSections = {
  readonly agents: AgentsState
  readonly config: ConfigState
  readonly jobs: JobBoardState
  readonly loop: LoopState
}

export type OmoStateOutput = OmoStateSections & {
  readonly toasts: readonly OmoToastRecord[]
}

// The version-floor notice state (the V2 TUI entry floor toast decision).
export type OmoNoticeOutput =
  | { readonly show: false }
  | { readonly show: true; readonly title: string; readonly message: string; readonly duration: number }

const OMO_RPC_ID = "omo"

const EMPTY_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
}

const SECTION_SCHEMA = { type: "object" }

const TOAST_SCHEMA = {
  type: "object",
  required: ["id", "message", "variant"],
}

export const omoRpcContract = {
  id: OMO_RPC_ID,
  methods: {
    state: {
      input: EMPTY_INPUT_SCHEMA,
      output: {
        type: "object",
        required: ["agents", "config", "jobs", "loop", "toasts"],
        properties: {
          agents: SECTION_SCHEMA,
          config: SECTION_SCHEMA,
          jobs: SECTION_SCHEMA,
          loop: SECTION_SCHEMA,
          toasts: { type: "array", items: TOAST_SCHEMA },
        },
      },
      errors: {
        unavailable: { type: "object", additionalProperties: false },
      },
    },
    notice: {
      input: EMPTY_INPUT_SCHEMA,
      output: {
        type: "object",
        required: ["show"],
        properties: {
          show: { type: "boolean" },
          title: { type: "string" },
          message: { type: "string" },
          duration: { type: "number" },
        },
      },
    },
  },
  events: {},
} satisfies Rpc.PortableDefinition
