import { buildUnsupportedHostNotice, OPENCODE_V2_NOTICE_DURATION_MS } from "../startup-notice"
import { parseHostVersion, type HostVersionInput } from "../version-guard"
import type { V2RuntimePluginContext } from "../runtime/start-v2-runtime"
import type { V2Runtime } from "../runtime/stop-v2-runtime"
import type { V2AdapterRegistration } from "../runtime/adapters"
import { setToastSink, removeToastSink } from "./channel-registry"
import {
  omoRpcContract,
  type OmoNoticeOutput,
  type OmoStateOutput,
  type OmoStateSections,
  type OmoToastInput,
} from "./contract"
import { readOmoStateSections } from "./state-sections"
import { createToastQueue, type ToastQueue, type ToastScheduler } from "./toast-queue"

// The omo RPC channel server half (plan task 36): registers the contract on
// the ctx rpc domain, serves omo.state from the roster sections plus the
// toast queue and omo.notice from the version-floor decision, and exposes the
// queue as the per-directory toast sink the client shim enqueues into. The
// handlers never throw past the registration: a failing state read answers
// the declared unavailable error and the next caller is served unchanged.

export type OmoRpcCallContext = {
  readonly signal: AbortSignal
  readonly error: (message: string) => { readonly data: { readonly message: string } }
}

export type OmoRpcRegistration = { readonly dispose: () => Promise<void> }

// Structural mirror of the pinned RpcDomain.register slice
// (promise/rpc.d.ts:17-22); the fake ctx rpc domain satisfies it, the real
// ctx is asserted to it by the adapter like every other domain slice.
export type OmoRpcRegisterContext = {
  readonly rpc: {
    register(
      definition: {
        readonly id: string
        readonly methods?: Record<string, unknown>
        readonly events?: Record<string, unknown>
      },
      handlers: Record<string, (input: never, context: OmoRpcCallContext) => Promise<unknown>>,
    ): Promise<OmoRpcRegistration>
  }
}

export type V2OmoRpcChannel = {
  readonly registration: OmoRpcRegistration
  readonly queue: ToastQueue
  readonly enqueue: (toast: OmoToastInput) => void
  readonly dispose: () => Promise<void>
}

export type OmoRpcChannelInput = {
  readonly ctx: OmoRpcRegisterContext
  readonly directory: string
  readonly hostVersion?: HostVersionInput
  readonly readSections: () => Promise<OmoStateSections>
  readonly readNotice?: () => Promise<OmoNoticeOutput>
  readonly scheduler?: ToastScheduler
}

const realToastScheduler: ToastScheduler = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms)
    return () => clearTimeout(handle)
  },
}

// Mirrors src/opencode-v2/tui-entry.ts: no reported version shows nothing.
function floorNoticeOf(hostVersion: HostVersionInput | undefined): OmoNoticeOutput {
  const version = hostVersion?.version
  if (typeof version !== "string" || version.length === 0) return { show: false }
  const support = parseHostVersion(hostVersion ?? {})
  if (support.ok) return { show: false }
  const notice = buildUnsupportedHostNotice(support.found)
  return { show: true, title: notice.title, message: notice.message, duration: OPENCODE_V2_NOTICE_DURATION_MS }
}

export async function createOmoRpcChannel(input: OmoRpcChannelInput): Promise<V2OmoRpcChannel> {
  const queue = createToastQueue({ scheduler: input.scheduler ?? realToastScheduler })
  const handlers = {
    state: async (_input: never, context: OmoRpcCallContext) => {
      try {
        const sections = await input.readSections()
        const output: OmoStateOutput = { ...sections, toasts: queue.current() }
        return output
      } catch (error) {
        return context.error(error instanceof Error ? error.message : String(error))
      }
    },
    notice: async (_input: never) =>
      input.readNotice !== undefined ? await input.readNotice() : floorNoticeOf(input.hostVersion),
  }
  const registration = await input.ctx.rpc.register(omoRpcContract, handlers)
  const channel: V2OmoRpcChannel = {
    registration,
    queue,
    enqueue: (toast) => {
      queue.enqueue(toast)
    },
    dispose: async () => {
      removeToastSink(input.directory)
      await registration.dispose()
      queue.dispose()
    },
  }
  setToastSink(input.directory, channel)
  return channel
}

export type OmoHostAppContext = { readonly app?: HostVersionInput }

export const v2RpcChannelAdapterRegistration: V2AdapterRegistration = {
  id: "v2-rpc-channel",
  register: async ({ ctx, runtime }) => {
    const directory = ctx.location.directory
    const channel = await createOmoRpcChannel({
      ctx: ctx as V2RuntimePluginContext & OmoRpcRegisterContext,
      directory,
      hostVersion: (ctx as V2RuntimePluginContext & OmoHostAppContext).app,
      readSections: () => readOmoStateSections({ directory }),
    })
    runtime.subscriptions?.push({
      stop: () => channel.dispose(),
    })
  },
}
