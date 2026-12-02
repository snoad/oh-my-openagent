import type { OmoNoticeOutput, OmoStateOutput } from "../rpc/contract"

// Local structural mirrors of the pinned OpenCode 2 TUI context members this
// adapter consumes (contract documentation: node_modules/@opencode/plugin/
// dist/tui/context.d.ts of the pinned SDK, read but never imported). Every
// member is optional: the setup validates the slice it needs and degrades
// instead of throwing into the host. Function members are declared with
// method syntax so the pinned host context stays assignable under
// strictFunctionTypes (bivariant parameter checking).

export type TuiToastVariant = "info" | "success" | "warning" | "error"

export type TuiToastOptions = {
  readonly title?: string
  readonly message: string
  readonly variant?: TuiToastVariant
  readonly duration?: number
}

export type TuiToast = {
  show(options: TuiToastOptions): void
}

export type TuiSlotPlacement = "prepend" | "append" | "before" | "after" | "replace"

// Exactly one placement key names the target slot path; kept structural
// (loose) so the pinned mutually-exclusive claim shape stays assignable.
export type TuiSlotClaim = {
  render(input: unknown): unknown
} & Partial<Record<TuiSlotPlacement, string>>

export type TuiUi = {
  readonly toast?: TuiToast
  slot?(claim: TuiSlotClaim): () => void
}

export type TuiKeymapCommand = {
  readonly id?: string
  readonly title?: string
  readonly enabled?: boolean | (() => boolean)
  run(input?: string): void | false | Promise<void>
}

export type TuiKeymapLayer = {
  readonly mode?: string
  readonly enabled?: boolean | (() => boolean)
  readonly priority?: number
  readonly commands?: readonly TuiKeymapCommand[]
  readonly bindings?: readonly string[]
}

export type TuiKeymap = {
  layer(factory: () => TuiKeymapLayer): void
}

export type TuiDataEvent = {
  readonly type?: string
}

export type TuiData = {
  on(type: string, handler: (event: TuiDataEvent) => void): () => void
  listen(handler: (event: { readonly details?: unknown }) => void): () => void
}

export type TuiStoreEntry<Value extends object> = readonly [Value, (mutation: (draft: Value) => void) => Promise<void>]

export type TuiMemoryEntry<Value extends object> = readonly [Value, (mutation: (draft: Value) => void) => void]

export type TuiStorage = {
  store<Value extends object>(key: string, options: { readonly initial: Value }): TuiStoreEntry<Value>
  memory<Value extends object>(key: string, options: { readonly initial: Value }): TuiMemoryEntry<Value>
}

export type TuiApp = {
  readonly version?: string
}

export type TuiLocation = {
  readonly directory?: string
}

// The client slice: context.client.rpc(definition) answered for the omo
// contract (the pinned TUI context carries no rpc member of its own).
// events.on returns an unsubscribe, events.subscribe returns the push
// stream, both scoped to the contract's toast event.
export type OmoToastPushEvent = {
  readonly type?: string
  readonly data?: Record<string, never>
  readonly location?: TuiLocation
}

export type OmoTuiRpcClient = {
  state(input?: Record<string, never>): Promise<OmoStateOutput>
  notice(input?: Record<string, never>): Promise<OmoNoticeOutput>
  events: {
    on(name: "toast", handler: (event: OmoToastPushEvent) => Promise<void> | void): () => void
    subscribe(name: "toast"): AsyncIterable<OmoToastPushEvent>
  }
}

export type TuiClientSlice = {
  rpc(definition: unknown): unknown
}

export type TuiSetupContext = {
  readonly app?: TuiApp
  readonly location?: TuiLocation
  readonly ui?: TuiUi
  readonly keymap?: TuiKeymap
  readonly client?: TuiClientSlice
  readonly data?: TuiData
  readonly storage?: TuiStorage
  // Pinned context members the roster consumes (tui/context.d.ts:491-492):
  // theme is the host's nested ResolvedTheme, kept unknown because the host
  // type is never imported (the boundary rule); themeMode picks the accent
  // hue step.
  readonly theme?: unknown
  readonly themeMode?: "dark" | "light"
}
