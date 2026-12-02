import { omoRpcContract, type OmoStateOutput, type OmoToastRecord } from "../rpc/contract"
import { opencodeV2Tui } from "../tui-entry"
import type { TuiPollScheduler } from "../tui/toast-poller"
import type { OmoToastPushEvent, TuiClientSlice, TuiSetupContext } from "../tui/tui-context-types"

// The hermetic TUI host shared by the entry tests and the H-TUI-SETUP parity
// row: a manual awaitable scheduler (no real timers), an in-memory omo rpc
// state answered behind the real contract object, and a recording toast
// sink. The hand-written client mirrors the structural slice the setup
// consumes; every state read resolves from the live `toasts` array the same
// way the pinned client re-reads after a server restart. replaceClient swaps
// in a fresh client instance with its own event registry the way a server
// restart replaces the pinned host client.

export type TuiManualScheduler = TuiPollScheduler & {
  readonly intervals: readonly number[]
  readonly pending: () => number
  readonly advance: (rounds: number) => Promise<void>
}

export type FakeShownToast = {
  readonly title?: string
  readonly message: string
  readonly variant?: string
  readonly duration?: number
}

type FakePushHandler = (event: OmoToastPushEvent) => Promise<void> | void

export type FakeTuiHost = {
  readonly context: TuiSetupContext
  readonly shown: FakeShownToast[]
  readonly scheduler: TuiManualScheduler
  readonly toasts: OmoToastRecord[]
  readonly stateReads: { count: number }
  readonly definitions: unknown[]
  readonly pushHandlers: FakePushHandler[]
  readonly replacedPushHandlers: readonly (readonly FakePushHandler[])[]
  readonly replaceClient: () => void
  readonly failNextState: { value: boolean }
  readonly queueToast: (toast: OmoToastRecord) => void
  readonly firePush: (event?: OmoToastPushEvent) => Promise<void>
}

function createManualTuiScheduler(): TuiManualScheduler {
  let pending: Array<{ callback: () => void | Promise<void> }> = []
  const intervals: number[] = []
  return {
    setTimeout: (callback, ms) => {
      intervals.push(ms)
      pending.push({ callback })
      return () => {
        pending = pending.filter((timer) => timer.callback !== callback)
      }
    },
    intervals,
    pending: () => pending.length,
    advance: async (rounds) => {
      for (let round = 0; round < rounds; round += 1) {
        const due = pending
        pending = []
        for (const timer of due) await timer.callback()
      }
    },
  }
}

function fakeOmoState(toasts: readonly OmoToastRecord[]): OmoStateOutput {
  return {
    agents: { kind: "none" },
    config: { kind: "valid" },
    jobs: { kind: "none" },
    loop: { kind: "none" },
    toasts,
  }
}

// The pinned host Context satisfies TuiSetupContext, so passing the fake
// through the entry's own signature is the same host-boundary narrowing the
// runtime adapters apply, without an SDK type import.
export function callOpencodeV2TuiSetup(context: TuiSetupContext): ReturnType<typeof opencodeV2Tui.setup> {
  return opencodeV2Tui.setup(context as Parameters<typeof opencodeV2Tui.setup>[0])
}

export function createFakeOmoHost(options?: {
  readonly version?: string
  readonly location?: { readonly directory?: string }
  readonly toasts?: readonly OmoToastRecord[]
}): FakeTuiHost {
  const shown: FakeShownToast[] = []
  const toasts: OmoToastRecord[] = [...(options?.toasts ?? [])]
  const stateReads = { count: 0 }
  const definitions: unknown[] = []
  const registries: FakePushHandler[][] = []
  const replacedRegistries: FakePushHandler[][] = []
  const failNextState = { value: false }
  const scheduler = createManualTuiScheduler()

  const currentRegistry = (): FakePushHandler[] => registries.at(-1) ?? []

  const createClient = (): TuiClientSlice => {
    const handlers: FakePushHandler[] = []
    registries.push(handlers)
    return {
      rpc: (definition) => {
        definitions.push(definition)
        return {
          state: async () => {
            stateReads.count += 1
            if (failNextState.value) {
              failNextState.value = false
              throw new Error("omo state unavailable")
            }
            return fakeOmoState(toasts)
          },
          notice: async () => ({ show: false }),
          events: {
            on: (_name: string, handler: FakePushHandler) => {
              handlers.push(handler)
              return () => {
                const index = handlers.indexOf(handler)
                if (index >= 0) handlers.splice(index, 1)
              }
            },
            subscribe: async function* (): AsyncIterable<OmoToastPushEvent> {},
          },
        }
      },
    }
  }

  let currentClient: TuiClientSlice = createClient()
  const context: TuiSetupContext = {
    app: { version: options?.version ?? "2.4.1" },
    location: options?.location,
    ui: {
      toast: {
        show: (toastOptions) => {
          shown.push({ ...toastOptions })
        },
      },
    },
    get client() {
      return currentClient
    },
  }
  return {
    context,
    shown,
    scheduler,
    toasts,
    stateReads,
    definitions,
    get pushHandlers() {
      return currentRegistry()
    },
    replacedPushHandlers: replacedRegistries,
    replaceClient: () => {
      replacedRegistries.push(currentRegistry())
      currentClient = createClient()
    },
    failNextState,
    queueToast: (toast) => {
      toasts.push(toast)
    },
    firePush: async (event) => {
      const pushEvent: OmoToastPushEvent = event ?? { type: "rpc.omo.toast", data: {} }
      for (const handler of [...currentRegistry()]) await handler(pushEvent)
    },
  }
}
