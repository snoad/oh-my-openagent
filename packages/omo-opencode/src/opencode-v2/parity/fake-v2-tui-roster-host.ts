import { omoRpcContract, type OmoStateOutput, type OmoStateSections } from "../rpc/contract"
import type { RosterSolidRuntime } from "../tui/roster-types"
import type { TuiPollScheduler } from "../tui/toast-poller"
import type {
  OmoToastPushEvent,
  TuiClientSlice,
  TuiDataEvent,
  TuiSetupContext,
  TuiSlotClaim,
} from "../tui/tui-context-types"
import { fakeResolvedHostTheme } from "./fake-v2-tui-theme"

// The hermetic TUI host of the roster rows (plan task 38): a manual
// awaitable scheduler, an omo rpc client serving a mutable sections holder
// behind the real contract object, a recording ui.slot, a data domain that
// records agent.updated handlers, and a recording solid runtime whose
// materialized trees are inspectable as data. Hand-written structural fakes
// only, no mock.module.

export type FakeRosterNode = {
  readonly tag: string
  readonly props: Record<string, unknown>
  readonly children: FakeRosterNode[]
  readonly texts: string[]
}

export type FakeRosterManualScheduler = TuiPollScheduler & {
  readonly intervals: readonly number[]
  readonly pending: () => number
  readonly advance: (rounds: number) => Promise<void>
}

export type FakeRosterHost = {
  readonly context: TuiSetupContext
  readonly scheduler: FakeRosterManualScheduler
  readonly sections: { current: OmoStateSections }
  readonly stateReads: { count: number }
  readonly failNextState: { value: boolean }
  readonly claims: TuiSlotClaim[]
  readonly unregisters: { count: number }
  readonly agentUpdatedHandlers: { count: number }
  readonly fireAgentUpdated: () => Promise<void>
  readonly lines: string[]
  readonly setSections: (next: OmoStateSections) => void
}

export type FakeRosterHostOptions = {
  readonly withoutSlot?: boolean
  readonly withoutClient?: boolean
  readonly solid?: RosterSolidRuntime
}

function createManualRosterScheduler(): FakeRosterManualScheduler {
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

function isFakeNode(value: unknown): value is FakeRosterNode {
  return typeof value === "object" && value !== null && "tag" in value && "children" in value && "texts" in value
}

export function fakeNodeTexts(value: unknown): string[] {
  if (!isFakeNode(value)) return []
  return [...value.texts, ...value.children.flatMap((child) => fakeNodeTexts(child))]
}

export function createFakeSolidRuntime(): RosterSolidRuntime {
  return {
    createElement: (tag) => ({ tag, props: {}, children: [], texts: [] }),
    insert: (parent, child) => {
      if (!isFakeNode(parent)) return
      if (typeof child === "string") {
        parent.texts.push(child)
        return
      }
      if (isFakeNode(child)) parent.children.push(child)
    },
    setProp: (node, name, value) => {
      if (!isFakeNode(node)) return
      node.props[name] = value
      return value
    },
  }
}

// One macrotask boundary so a fire-and-forget refresh settles (no fixed sleeps).
function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

export function createFakeRosterHost(
  options: FakeRosterHostOptions & { readonly initial?: OmoStateSections } = {},
): FakeRosterHost {
  const scheduler = createManualRosterScheduler()
  const claims: TuiSlotClaim[] = []
  const unregisters = { count: 0 }
  const lines: string[] = []
  const stateReads = { count: 0 }
  const failNextState = { value: false }
  const sections: { current: OmoStateSections } = {
    current: options.initial ?? {
      agents: { kind: "none" },
      config: { kind: "valid" },
      jobs: { kind: "none" },
      loop: { kind: "none" },
      roster: { kind: "rows", rows: [{ label: "sisyphus", model: "glm" }] },
      sidebar: { enabled: true },
    },
  }
  const agentHandlers: Array<(event: TuiDataEvent) => unknown> = []

  const client: TuiClientSlice = {
    rpc: (definition) => {
      if (definition !== omoRpcContract) throw new Error("unexpected rpc contract")
      return {
        state: async () => {
          stateReads.count += 1
          if (failNextState.value) throw new Error("omo state unavailable")
          const output: OmoStateOutput = { ...sections.current, toasts: [] }
          return output
        },
        notice: async () => ({ show: false }),
        events: {
          on: (_name: string, _handler: (event: OmoToastPushEvent) => Promise<void> | void) => () => undefined,
          subscribe: async function* (): AsyncIterable<OmoToastPushEvent> {},
        },
      }
    },
  }

  const context: TuiSetupContext = {
    app: { version: "2.4.1" },
    location: { directory: "/wt/roster-host" },
    theme: fakeResolvedHostTheme,
    themeMode: "dark",
    ui: options.withoutSlot
      ? {}
      : {
          slot: (claim) => {
            claims.push(claim)
            return () => {
              unregisters.count += 1
            }
          },
        },
    client: options.withoutClient ? undefined : client,
    data: {
      on: (_type, handler) => {
        agentHandlers.push(handler)
        return () => {
          const index = agentHandlers.indexOf(handler)
          if (index >= 0) agentHandlers.splice(index, 1)
        }
      },
      listen: () => () => undefined,
    },
  }

  return {
    context,
    scheduler,
    sections,
    stateReads,
    failNextState,
    claims,
    unregisters,
    agentUpdatedHandlers: {
      get count() {
        return agentHandlers.length
      },
    },
    fireAgentUpdated: async () => {
      await Promise.all([...agentHandlers].map((handler) => handler({ type: "agent.updated" })))
      await yieldMacrotask()
    },
    lines,
    setSections: (next) => {
      sections.current = next
    },
  }
}
