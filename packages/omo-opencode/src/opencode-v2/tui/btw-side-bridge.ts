import type {
  BtwSession,
  BtwSessionMessage,
  BtwSideControllerDependencies,
} from "../../features/btw-side/tui-controller-types"
import { omoBtwContract } from "../rpc/btw/contract-btw"
import type {
  BtwDataView,
  BtwMessageView,
  BtwRouteView,
  BtwSideContextView,
  OmoBtwRpcClientView,
  BtwSessionView,
} from "./btw-side-types"

// The V2 controller dependency bridge of the btw-side port (plan task 39),
// replacing the V1 features/btw-side/tui-session-bridge.ts: the current
// session comes from ui.router.current (context.d.ts L421-431), the session
// and message reads come from the ctx.data cache, and every control action
// (create, prompt, abort, remove) goes through the omo-btw rpc channel. The
// rpc subclient is resolved fresh per call because the pinned host replaces
// context.client after a server restart.

function isOmoBtwRpcClient(value: unknown): value is OmoBtwRpcClientView {
  if (typeof value !== "object" || value === null) return false
  for (const method of ["create", "prompt", "abort", "remove"] as const) {
    if (!(method in value)) return false
    if (typeof (value as Record<string, unknown>)[method] !== "function") return false
  }
  return true
}

export function resolveBtwRpcClient(context: BtwSideContextView): OmoBtwRpcClientView | undefined {
  const client = context.client
  if (client === undefined || typeof client.rpc !== "function") return undefined
  const candidate: unknown = client.rpc(omoBtwContract)
  return isOmoBtwRpcClient(candidate) ? candidate : undefined
}

export function currentBtwSessionID(context: BtwSideContextView): string | undefined {
  const route: BtwRouteView | undefined = context.ui?.router?.current()
  return route?.type === "session" ? route.sessionID : undefined
}

function sessionOf(view: BtwSessionView): BtwSession {
  return {
    id: view.id,
    title: view.title ?? "",
    ...(view.agent === undefined ? {} : { agent: view.agent }),
    ...(view.model === undefined ? {} : { model: { providerID: view.model.providerID, id: view.model.id } }),
  }
}

function messageOf(view: BtwMessageView): BtwSessionMessage | undefined {
  if (view.type !== "user" && view.type !== "assistant") return undefined
  const completed = view.time?.completed
  return {
    info: {
      id: view.id,
      role: view.type,
      ...(completed === undefined ? {} : { time: { completed } }),
    },
  }
}

export type BtwSideBridgeInput = {
  readonly context: BtwSideContextView
  readonly requestRender?: () => void
}

export function createBtwSideControllerDependencies(input: BtwSideBridgeInput): BtwSideControllerDependencies {
  const { context } = input
  return {
    getCurrentSessionID: () => currentBtwSessionID(context),
    getSession: (sessionID) => {
      const view = context.data?.session?.get(sessionID)
      return view === undefined ? undefined : sessionOf(view)
    },
    getMessages: (sessionID) =>
      (context.data?.session?.message.list(sessionID) ?? []).flatMap((view) => {
        const message = messageOf(view)
        return message === undefined ? [] : [message]
      }),
    createSession: async (createInput) => {
      const client = resolveBtwRpcClient(context)
      if (client === undefined) throw new Error("omo-btw rpc client unavailable")
      return client.create({
        title: createInput.title,
        ...(createInput.agent === undefined ? {} : { agent: createInput.agent }),
        ...(createInput.model === undefined ? {} : { model: createInput.model }),
        metadata: createInput.metadata,
      })
    },
    navigateSession: (sessionID) => {
      context.ui?.router?.navigate({ type: "session", sessionID })
    },
    abortSession: async (sessionID) => {
      const client = resolveBtwRpcClient(context)
      if (client === undefined) throw new Error("omo-btw rpc client unavailable")
      await client.abort({ sessionID })
    },
    deleteSession: async (sessionID) => {
      const client = resolveBtwRpcClient(context)
      if (client === undefined) throw new Error("omo-btw rpc client unavailable")
      const result = await client.remove({ sessionID })
      if (!result.deleted) throw new Error("BTW session was not deleted")
    },
    showToast: (message) => {
      context.ui?.toast?.show({ message, variant: "warning" })
    },
    requestRender: input.requestRender ?? (() => undefined),
  }
}
