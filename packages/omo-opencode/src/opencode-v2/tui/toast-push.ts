import { omoRpcContract } from "../rpc/contract"
import type { OmoTuiRpcClient, OmoToastPushEvent, TuiClientSlice, TuiSetupContext } from "./tui-context-types"

// The rpc.omo.toast push half of the V2 TUI setup. The pinned host replaces
// context.client when the server restarts, so the subscription is rebound
// whenever the resolved contract client differs from the one the push is
// currently bound to: setup binds once and the poll's per-tick onTick hook
// re-checks without the poller knowing about pushes.

function isOmoRpcClient(value: unknown): value is OmoTuiRpcClient {
  if (typeof value !== "object" || value === null) return false
  if (!("state" in value) || !("notice" in value) || !("events" in value)) return false
  const { state, notice } = value
  if (typeof state !== "function" || typeof notice !== "function") return false
  const { events } = value
  if (typeof events !== "object" || events === null) return false
  if (!("on" in events) || typeof events.on !== "function") return false
  if (!("subscribe" in events) || typeof events.subscribe !== "function") return false
  return true
}

// The pinned client changes after a server restart, so the contract client is
// resolved from context.client at the moment of every call. One resolved
// subclient is memoized per host client object: hosts that hand out a fresh
// subclient per rpc() call would otherwise trip the identity comparison and
// resubscribe on every tick, while a replaced context.client misses the
// WeakMap and rebinds.
const resolvedClients = new WeakMap<TuiClientSlice, OmoTuiRpcClient>()

export function readOmoRpcClient(context: TuiSetupContext): OmoTuiRpcClient | undefined {
  const outer = context.client
  if (outer === undefined || (typeof outer !== "object" && typeof outer !== "function")) return undefined
  const cached = resolvedClients.get(outer)
  if (cached !== undefined) return cached
  const candidate: unknown = outer.rpc(omoRpcContract)
  if (!isOmoRpcClient(candidate)) return undefined
  resolvedClients.set(outer, candidate)
  return candidate
}

// External clients receive events from every location; a push that carries a
// location foreign to this TUI is ignored, one without a location matches.
function toastPushMatchesLocation(event: OmoToastPushEvent, context: TuiSetupContext): boolean {
  const eventDirectory = event.location?.directory
  if (eventDirectory === undefined) return true
  const ownDirectory = context.location?.directory
  return ownDirectory !== undefined && ownDirectory === eventDirectory
}

export function createToastPushBinder(input: {
  readonly context: TuiSetupContext
  readonly readClient: () => OmoTuiRpcClient | undefined
  readonly deliver: () => Promise<void>
}): {
  readonly rebind: () => void
  readonly stop: () => void
  readonly active: () => boolean
} {
  let boundClient: OmoTuiRpcClient | undefined
  let unsubscribe: (() => void) | undefined

  const drop = (): void => {
    unsubscribe?.()
    unsubscribe = undefined
    boundClient = undefined
  }

  return {
    rebind: () => {
      const client = input.readClient()
      if (client === boundClient) return
      drop()
      if (client === undefined) return
      boundClient = client
      unsubscribe = client.events.on("toast", (event) => {
        if (!toastPushMatchesLocation(event, input.context)) return undefined
        return input.deliver()
      })
    },
    stop: drop,
    active: () => boundClient !== undefined,
  }
}
