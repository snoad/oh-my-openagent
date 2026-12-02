import type { Rpc } from "@opencode/plugin"

import type {
  AgentsState,
  ConfigState,
  JobBoardState,
  LoopState,
  RosterState,
} from "../../features/tui-sidebar/state-types"

// The omo RPC contract between the OpenCode 2 server part and TUI part (plan
// task 36 of the opencode-v2-compat plan, GAP-9 transport). The server part
// registers it with ctx.rpc.register; the TUI part has no rpc member on its
// context (pinned tui/context.d.ts:483-499) and calls the methods through its
// HTTP client (context.client.rpc). The pinned client does expose
// server-to-caller events: events.subscribe(name, options?) and
// events.on(name, handler, options?) on RpcClient
// (node_modules/.bun/@opencode+plugin@2.4.1+f45f8a5223a2d166/node_modules/@opencode/client/dist/promise/rpc.d.ts:14-16),
// so the contract declares the toast push event and the server emits it
// whenever the queue changes; the TUI side consumes the push (task 37) and
// keeps the V1 sidebar 1s poll (features/tui-sidebar/constants.ts
// POLL_INTERVAL_MS) as the fallback.

export type OmoToastVariant = "info" | "success" | "warning" | "error"

export type OmoToastInput = {
  readonly title?: string
  readonly message: string
  readonly variant: OmoToastVariant
  readonly duration?: number
}

export type OmoToastRecord = { readonly id: string } & OmoToastInput

// The sidebar gate the V1 TUI derived locally from validatePluginConfig
// (src/tui.ts:126-128): disabled only when the config sets
// tui.sidebar.enabled to false explicitly.
export type OmoSidebarGate = { readonly enabled: boolean }

// The roster sections the V1 sidebar derives (src/tui.ts readView), served
// verbatim so the TUI side renders the same state types. roster and sidebar
// (plan task 38) are optional on the wire type so a payload of an older
// server stays assignable; the schema requires them and
// readOmoStateSections always serves them.
export type OmoStateSections = {
  readonly agents: AgentsState
  readonly config: ConfigState
  readonly jobs: JobBoardState
  readonly loop: LoopState
  readonly roster?: RosterState
  readonly sidebar?: OmoSidebarGate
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

const SIDEBAR_GATE_SCHEMA = {
  type: "object",
  required: ["enabled"],
  properties: { enabled: { type: "boolean" } },
}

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
        required: ["agents", "config", "jobs", "loop", "roster", "sidebar", "toasts"],
        properties: {
          agents: SECTION_SCHEMA,
          config: SECTION_SCHEMA,
          jobs: SECTION_SCHEMA,
          loop: SECTION_SCHEMA,
          roster: SECTION_SCHEMA,
          sidebar: SIDEBAR_GATE_SCHEMA,
          toasts: { type: "array", items: TOAST_SCHEMA },
        },
      },
      errors: {
        unavailable: {
          type: "object",
          properties: { message: { type: "string" } },
          required: ["message"],
          additionalProperties: false,
        },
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
  events: {
    toast: { schema: { type: "object", additionalProperties: false } },
  },
} satisfies Rpc.PortableDefinition
