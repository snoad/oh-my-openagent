import type { TuiDataEvent } from "./tui-context-types"
import type { BtwDataView } from "./btw-side-types"

// Session-cache and rpc doubles of the fake OpenCode 2 TUI host (task 39),
// split out of btw-side-fake-host.ts to keep both files readable: the seed
// types describe the in-memory sessions, the view helpers project them into
// the structural Data.session cache shapes, and the rpc stub records every
// omo-btw call with deterministic side-session ids.

export type FakeBtwMessageSeed =
  | { readonly type: "user"; readonly id: string }
  | { readonly type: "assistant"; readonly id: string; readonly completed?: boolean }

export type FakeBtwSessionSeed = {
  readonly id: string
  readonly title?: string
  readonly agent?: string
  readonly model?: { readonly providerID: string; readonly id: string }
  readonly metadata?: { readonly [key: string]: unknown }
  readonly status?: "idle" | "running"
  readonly permissions?: number
  readonly forms?: number
  readonly messages?: readonly FakeBtwMessageSeed[]
}

export type FakeBtwRpcCall = { readonly method: string; readonly input: Record<string, unknown> }

function sessionViewOf(seed: FakeBtwSessionSeed): {
  id: string
  title?: string
  agent?: string
  model?: { providerID: string; id: string }
  metadata?: { readonly [key: string]: unknown }
  time: { created: number; updated: number }
} {
  return {
    id: seed.id,
    ...(seed.title === undefined ? {} : { title: seed.title }),
    ...(seed.agent === undefined ? {} : { agent: seed.agent }),
    ...(seed.model === undefined ? {} : { model: seed.model }),
    ...(seed.metadata === undefined ? {} : { metadata: seed.metadata }),
    time: { created: 1, updated: 1 },
  }
}

function messageViewsOf(seed: FakeBtwSessionSeed | undefined): Array<{
  id: string
  type: string
  time?: { created: number; completed?: number }
}> {
  return (seed?.messages ?? []).map((message) =>
    message.type === "user"
      ? { id: message.id, type: "user", time: { created: 1 } }
      : {
          id: message.id,
          type: "assistant",
          time: message.completed === true ? { created: 1, completed: 2 } : { created: 1 },
        },
  )
}

export function createBtwDataStub(
  store: Map<string, FakeBtwSessionSeed>,
  deletedHandlers: Map<string, Array<(event: TuiDataEvent) => void>>,
): BtwDataView {
  const seedOf = (sessionID: string): FakeBtwSessionSeed | undefined => store.get(sessionID)
  return {
    on(type: string, handler: (event: TuiDataEvent) => void) {
      const handlers = deletedHandlers.get(type) ?? []
      handlers.push(handler)
      deletedHandlers.set(type, handlers)
      return () => {
        const index = handlers.indexOf(handler)
        if (index >= 0) handlers.splice(index, 1)
      }
    },
    listen: () => () => undefined,
    session: {
      list: () => [...store.values()].map((seed) => sessionViewOf(seed)),
      get: (sessionID: string) => {
        const seed = seedOf(sessionID)
        return seed === undefined ? undefined : sessionViewOf(seed)
      },
      status: (sessionID: string) => seedOf(sessionID)?.status ?? "idle",
      message: { list: (sessionID: string) => messageViewsOf(seedOf(sessionID)) },
      permission: { list: (sessionID: string) => Array.from({ length: seedOf(sessionID)?.permissions ?? 0 }) },
      form: { list: (sessionID: string) => Array.from({ length: seedOf(sessionID)?.forms ?? 0 }) },
    },
  }
}

export type BtwRpcStub = {
  readonly calls: FakeBtwRpcCall[]
  readonly definitions: unknown[]
  readonly createdSessionIDs: string[]
  readonly fail: { value: boolean }
  rpc(definition: unknown): unknown
}

export function createBtwRpcStub(): BtwRpcStub {
  const calls: FakeBtwRpcCall[] = []
  const definitions: unknown[] = []
  const createdSessionIDs: string[] = []
  const fail = { value: false }
  const failOr = <T>(method: string, value: T): T => {
    if (fail.value) {
      fail.value = false
      throw new Error(`fake btw rpc: ${method} failed`)
    }
    return value
  }
  return {
    calls,
    definitions,
    createdSessionIDs,
    fail,
    rpc(definition: unknown) {
      definitions.push(definition)
      let createCount = 0
      return {
        create: async (input: Record<string, unknown>) => {
          calls.push({ method: "create", input })
          createCount += 1
          const id = `ses_side_${createCount}`
          createdSessionIDs.push(id)
          return failOr("create", { id, title: input.title })
        },
        prompt: async (input: Record<string, unknown>) => {
          calls.push({ method: "prompt", input })
          return failOr("prompt", { delivered: true })
        },
        abort: async (input: Record<string, unknown>) => {
          calls.push({ method: "abort", input })
          return failOr("abort", { interrupted: true })
        },
        remove: async (input: Record<string, unknown>) => {
          calls.push({ method: "remove", input })
          return failOr("remove", { deleted: true })
        },
      }
    },
  }
}
