import type { TuiDataEvent, TuiSetupContext } from "./tui-context-types"
import {
  createBtwDataStub,
  createBtwRpcStub,
  type FakeBtwRpcCall,
  type FakeBtwSessionSeed,
} from "./btw-side-fake-domains"
import type { BtwUiView } from "./btw-side-types"

export type { FakeBtwMessageSeed, FakeBtwSessionSeed } from "./btw-side-fake-domains"

// The hand-written fake OpenCode 2 TUI host for the btw-side module tests and
// the H-TUI-BTW parity rows (task 39): a recording structural double of the
// pinned context members the module consumes (keymap layers, slot claims,
// router, dialog, toasts) assembled over the data and rpc doubles in
// btw-side-fake-domains.ts. No module mocks, no timers: the rpc methods
// record their calls and the dialog select parks on a resolvable promise.

export type FakeBtwKeymapCommand = {
  readonly id?: string
  readonly title?: string
  readonly group?: string
  readonly enabled?: boolean | (() => boolean)
  readonly bind?: false | string
  readonly palette?: true
  readonly slash?: { readonly name: string; readonly aliases?: readonly string[]; readonly arguments?: true }
  run(input?: string, event?: unknown): void | false | Promise<void>
}

export type FakeBtwKeymapLayer = {
  readonly mode?: string
  readonly enabled?: boolean | (() => boolean)
  readonly priority?: number
  readonly commands?: readonly FakeBtwKeymapCommand[]
  readonly bindings?: readonly string[]
}

export type FakeBtwRoute =
  | { readonly type: "home" }
  | { readonly type: "session"; readonly sessionID: string }
  | { readonly type: "plugin"; readonly id: string; readonly name: string }

export type FakeBtwHost = {
  readonly context: TuiSetupContext
  readonly shown: Array<{ readonly message: string; readonly variant?: string }>
  readonly layers: FakeBtwKeymapLayer[]
  readonly slotClaims: Array<{ readonly path: string; readonly render: (input: unknown) => unknown }>
  readonly rpcCalls: readonly FakeBtwRpcCall[]
  readonly rpcDefinitions: unknown[]
  readonly createdSessionIDs: readonly string[]
  readonly failRpc: { value: boolean }
  readonly lastDialogOptions:
    { readonly title: string; readonly options: readonly { readonly value: string }[]; current?: string } | undefined
  route(): FakeBtwRoute
  runCommand(id: string, input?: string, event?: unknown): Promise<void>
  renderFooter(sessionID?: string): unknown
  fireSessionDeleted(sessionID: string): void
  navigateSession(sessionID: string): void
  respondDialog(value: string | undefined): void
  dispose(): void
}

export async function drainMicrotasks(rounds = 40): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await Promise.resolve()
}

export async function captureWarnings(action: () => Promise<void> | void): Promise<string[]> {
  const lines: string[] = []
  const original = console.warn
  console.warn = (...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "))
  }
  try {
    await action()
    await drainMicrotasks()
  } finally {
    console.warn = original
  }
  return lines
}

export function createFakeBtwHost(sessions: readonly FakeBtwSessionSeed[] = [], directory = "/wt/btw"): FakeBtwHost {
  const store = new Map<string, FakeBtwSessionSeed>(sessions.map((seed) => [seed.id, seed]))
  const shown: Array<{ message: string; variant?: string }> = []
  const layers: FakeBtwKeymapLayer[] = []
  const slotClaims: Array<{ path: string; render: (input: unknown) => unknown }> = []
  const deletedHandlers = new Map<string, Array<(event: TuiDataEvent) => void>>()
  let currentRoute: FakeBtwRoute = { type: "home" }
  let dialog: { resolve: (value: string | undefined) => void } | undefined
  let dialogOptions: FakeBtwHost["lastDialogOptions"] = undefined
  const rpc = createBtwRpcStub()

  const ui: BtwUiView = {
    toast: {
      show: (options) => {
        shown.push({ message: options.message, variant: options.variant })
      },
    },
    slot(claim) {
      const placement = ["prepend", "append", "before", "after", "replace"].find((key) => key in claim) ?? ""
      const render = claim.render
      slotClaims.push({ path: placement === "" ? "" : String((claim as Record<string, unknown>)[placement]), render })
      return () => {
        const index = slotClaims.findIndex((entry) => entry.render === render)
        if (index >= 0) slotClaims.splice(index, 1)
      }
    },
    router: {
      current: () => currentRoute,
      navigate: (destination: FakeBtwRoute) => {
        currentRoute = destination
      },
    },
    dialog: {
      select: async (options) => {
        dialogOptions = {
          title: options.title,
          options: options.options.map((option) => ({ value: option.value })),
          current: options.current,
        }
        return new Promise<string | undefined>((resolve) => {
          dialog = { resolve }
        })
      },
      clear: () => undefined,
    },
  }

  const context: TuiSetupContext = {
    location: { directory },
    ui,
    keymap: {
      layer(factory: () => FakeBtwKeymapLayer) {
        layers.push(factory())
      },
    },
    data: createBtwDataStub(store, deletedHandlers),
    client: rpc,
  }

  return {
    context,
    shown,
    layers,
    slotClaims,
    rpcCalls: rpc.calls,
    rpcDefinitions: rpc.definitions,
    createdSessionIDs: rpc.createdSessionIDs,
    failRpc: rpc.fail,
    get lastDialogOptions() {
      return dialogOptions
    },
    route: () => currentRoute,
    async runCommand(id, input, event) {
      for (const layer of layers) {
        for (const command of layer.commands ?? []) {
          if (command.id !== id) continue
          if (typeof command.enabled === "function" && !command.enabled()) continue
          if (command.enabled === false) continue
          await command.run(input, event)
        }
      }
    },
    renderFooter(sessionID) {
      const claim = slotClaims.find((entry) => entry.path === "prompt.footer")
      return claim?.render({ sessionID, mode: "normal", showDetails: false })
    },
    fireSessionDeleted(sessionID) {
      const event: { type: string; data: { sessionID: string } } = { type: "session.deleted", data: { sessionID } }
      for (const handler of deletedHandlers.get("session.deleted") ?? []) {
        handler(event)
      }
    },
    navigateSession(sessionID) {
      currentRoute = { type: "session", sessionID }
    },
    respondDialog(value) {
      const pending = dialog
      dialog = undefined
      pending?.resolve(value)
    },
    dispose() {
      deletedHandlers.clear()
    },
  }
}
