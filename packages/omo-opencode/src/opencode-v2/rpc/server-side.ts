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
// toast queue and omo.notice from the version-floor decision, pushes the
// toast event on every queue change, and exposes the queue as the
// per-directory toast sink the client shim enqueues into. The handlers never
// throw past the registration: a failing state read answers the declared
// unavailable error and the next caller is served unchanged.

// Structural mirror of the pinned ErrorFactory slice
// (node_modules/.bun/@opencode+plugin@2.4.1+f45f8a5223a2d166/node_modules/@opencode/schema/dist/rpc.d.ts:93-98,
// ErrorArguments = [type, message, ...data]): the first argument is the
// declared error name, not the message. The returned handler error mirrors
// the pinned HandlerErrorFor loosely (type is the declared name, data is
// present when the schema demands it), so the fake ctx branded error stays
// assignable across the register boundary.
export type OmoHandlerError = {
  readonly type: string
  readonly message: string
  readonly data?: unknown
}

export type OmoRpcCallContext = {
  readonly signal: AbortSignal
  readonly error: (type: "unavailable", message: string, data: { readonly message: string }) => OmoHandlerError
}

export type OmoRpcRegistration = {
  readonly dispose: () => Promise<void>
  readonly events: { readonly emit: (name: "toast", data: Record<string, never>) => Promise<void> }
}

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
      handlers: Record<string, (input: unknown, context: OmoRpcCallContext) => Promise<unknown>>,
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
  readonly onEmitError?: (error: unknown) => void
}

const realToastScheduler: ToastScheduler = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms)
    return () => clearTimeout(handle)
  },
}

// The runtime adapter logging convention (console.warn + the [opencode-v2]
// prefix, as in V2/runtime/adapters.ts and start-v2-runtime.ts); the injected
// onEmitError replaces it where tests need to observe the call.
function logEmitError(error: unknown): void {
  console.warn(`[opencode-v2] rpc toast event emit failed: ${error instanceof Error ? error.message : String(error)}`)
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
  const onEmitError = input.onEmitError ?? logEmitError
  const handlers = {
    state: async (_input: unknown, context: OmoRpcCallContext) => {
      try {
        const sections = await input.readSections()
        const output: OmoStateOutput = { ...sections, toasts: queue.current() }
        return output
      } catch (error) {
        return context.error("unavailable", "omo state unavailable", {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
    notice: async (_input: unknown) =>
      input.readNotice !== undefined ? await input.readNotice() : floorNoticeOf(input.hostVersion),
  }
  const registration = await input.ctx.rpc.register(omoRpcContract, handlers)
  const channel: V2OmoRpcChannel = {
    registration,
    queue,
    enqueue: (toast) => {
      queue.enqueue(toast)
      void registration.events.emit("toast", {}).catch(onEmitError)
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
