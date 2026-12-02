import type { TuiData, TuiLocation, TuiUi } from "./tui-context-types"

// Structural views of the pinned OpenCode 2 TUI context members the btw-side
// module consumes (contract documentation: node_modules/@opencode/plugin/dist/
// tui/context.d.ts of the pinned 2.4.1 SDK, read but never imported). The
// frozen tui-context-types.ts carries only data.on/data.listen for the data
// domain, so the session cache, the ui.router/dialog extras and the keymap
// layer shape live here. Function members use method syntax so the pinned
// host context stays assignable under strictFunctionTypes (bivariant
// parameter checking), exactly like the frozen file does.

export type BtwSessionView = {
  readonly id: string
  readonly title?: string
  readonly agent?: string
  readonly model?: { readonly providerID: string; readonly id: string }
  readonly metadata?: { readonly [key: string]: unknown }
  readonly time: { readonly created: number; readonly updated: number }
}

export type BtwMessageView = {
  readonly id: string
  readonly type: string
  readonly time?: { readonly created: number; readonly completed?: number }
}

// The pinned Data.session cache (context.d.ts L38-72): the slices the port
// reads. status answers "idle" | "running"; permission and form lists answer
// the pending-request arrays (length is the only consumed fact).
export type BtwDataSessionCache = {
  list(): BtwSessionView[]
  get(sessionID: string): BtwSessionView | undefined
  status(sessionID: string): "idle" | "running"
  readonly message: { list(sessionID: string): BtwMessageView[] }
  readonly permission: { list(sessionID: string): readonly unknown[] | undefined }
  readonly form: { list(sessionID: string): readonly unknown[] | undefined }
}

export type BtwDataEventView = {
  readonly type?: string
  readonly data?: { readonly sessionID?: unknown }
}

export type BtwDataView = Omit<TuiData, "on"> & {
  on(type: string, handler: (event: BtwDataEventView) => void): () => void
  readonly session?: BtwDataSessionCache
}

// The pinned Route union (context.d.ts L116-126) narrowed to what the port
// dispatches on, and the ui.router slice (L427-430) that replaces the V1
// api.route.current/navigate pair.
export type BtwRouteView =
  | { readonly type: "home" }
  | { readonly type: "session"; readonly sessionID: string }
  | { readonly type: "plugin"; readonly id: string; readonly name: string }

export type BtwRouterView = {
  current(): BtwRouteView
  navigate(destination: BtwRouteView): void
}

export type BtwDialogSelectOption = {
  readonly title: string
  readonly value: string
  readonly description?: string
  readonly category?: string
  readonly disabled?: boolean
}

export type BtwDialogView = {
  select(options: {
    readonly title: string
    readonly placeholder?: string
    readonly options: readonly BtwDialogSelectOption[]
    readonly current?: string
  }): Promise<string | undefined>
  clear(): void
}

export type BtwUiView = TuiUi & {
  readonly router?: BtwRouterView
  readonly dialog?: BtwDialogView
}

// The pinned KeymapCommand/KeymapLayer fields (context.d.ts L343-383) the
// layer factory produces; the frozen TuiKeymapCommand lacks bind/palette/
// slash/group, so the fuller command shape lives here. run returns false to
// let the host continue the dispatch.
export type BtwKeymapCommandView = {
  readonly id?: string
  readonly title?: string
  readonly description?: string
  readonly group?: string
  readonly enabled?: boolean | (() => boolean)
  readonly bind?: false | string
  readonly palette?: true
  readonly slash?: { readonly name: string; readonly aliases?: readonly string[]; readonly arguments?: true }
  readonly suggested?: boolean | (() => boolean)
  run(input?: string, event?: unknown): void | false | Promise<void>
}

export type BtwKeymapLayerView = {
  readonly mode?: string
  readonly enabled?: boolean | (() => boolean)
  readonly priority?: number
  readonly commands?: readonly BtwKeymapCommandView[]
  readonly bindings?: readonly string[]
}

export type BtwKeymapView = {
  layer(factory: () => BtwKeymapLayerView): void
}

// The omo-btw rpc subclient (context.client.rpc(contractBtw) answer); the
// resolved client is read fresh per call because the pinned host replaces
// context.client after a server restart.
export type BtwRpcCreateInput = {
  readonly title: string
  readonly agent?: string
  readonly model?: { readonly providerID: string; readonly id: string }
  readonly metadata: Record<string, unknown>
}
export type BtwRpcCreateOutput = { readonly id: string; readonly title: string }
export type BtwRpcPromptInput = { readonly sessionID: string; readonly text: string }
export type BtwRpcPromptOutput = { readonly delivered: boolean }
export type BtwRpcAbortInput = { readonly sessionID: string }
export type BtwRpcAbortOutput = { readonly interrupted: boolean }
export type BtwRpcRemoveInput = { readonly sessionID: string }
export type BtwRpcRemoveOutput = { readonly deleted: boolean }

export type OmoBtwRpcClientView = {
  create(input: BtwRpcCreateInput): Promise<BtwRpcCreateOutput>
  prompt(input: BtwRpcPromptInput): Promise<BtwRpcPromptOutput>
  abort(input: BtwRpcAbortInput): Promise<BtwRpcAbortOutput>
  remove(input: BtwRpcRemoveInput): Promise<BtwRpcRemoveOutput>
}

// The pinned prompt.footer slot input (context.d.ts L136-140).
export type BtwFooterInput = {
  readonly sessionID?: string
  readonly mode: "normal" | "shell"
  readonly showDetails: boolean
}

// The btw-side context view: the frozen TuiSetupContext members plus the
// structural extras. The pinned host context satisfies the intersection at
// the single boundary narrowing in btw-side-wiring.ts.
export type BtwSideContextView = {
  readonly location?: TuiLocation
  readonly ui?: BtwUiView
  readonly keymap?: BtwKeymapView
  readonly data?: BtwDataView
  readonly client?: {
    rpc(definition: unknown): unknown
  }
}
