import type { SessionInboxUser, SessionPromptInput } from "@opencode/client"

import { BTW_SIDE_METADATA_KEY } from "../../../features/btw-side/metadata"
import { admitUserPrompt } from "../../client/prompt-raw"
import type { V2AdapterRegistration } from "../../runtime/adapters"
import type { V2RuntimePluginContext } from "../../runtime/start-v2-runtime"
import { omoBtwContract, type OmoBtwCreateInput } from "./contract-btw"
import type { OmoRpcCallContext, OmoRpcRegisterContext } from "../server-side"

// The omo-btw RPC channel server half (plan task 39): registers the contract
// on the ctx rpc domain exactly the way rpc/server-side.ts does (structural
// mirror of the pinned register slice, the pinned context.error factory,
// cleanup through runtime.subscriptions) and runs next to the untouched
// btw engine (context-injector, metadata, server-session-registry,
// btw-command-draft). create builds the side session with the btw metadata,
// prompt admits the queued question through the sanctioned prompt-raw seam
// (untagged: the question is the user's own submission, so the prompt hook
// and the chat.message pipeline run exactly like the V1 TUI prompt submit),
// abort interrupts and remove deletes.

type BtwServerSessionInfo = {
  readonly id: string
  readonly title?: string
}

export type BtwServerSessionDomain = {
  create(input?: {
    readonly title?: string
    readonly agent?: string
    readonly model?: { readonly providerID: string; readonly id: string }
    readonly metadata?: Record<string, unknown>
    readonly location?: { readonly directory: string }
  }): Promise<BtwServerSessionInfo>
  prompt(input: SessionPromptInput): Promise<SessionInboxUser>
  interrupt(input: { readonly sessionID: string }): Promise<{ readonly interrupted: boolean }>
  remove?(input: { readonly sessionID: string }): Promise<void>
}

export type BtwServerContext = OmoRpcRegisterContext & {
  readonly location?: { readonly directory: string }
  readonly session: BtwServerSessionDomain
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function createInputOf(rawInput: unknown): OmoBtwCreateInput | undefined {
  const record = recordOf(rawInput)
  if (record === undefined) return undefined
  if (!("title" in record) || !("metadata" in record)) return undefined
  const title = textOf(record.title)
  const metadata = recordOf(record.metadata)
  if (title === undefined || metadata === undefined) return undefined
  const agent = textOf(record.agent)
  const modelRecord = recordOf(record.model)
  const model =
    modelRecord === undefined
      ? undefined
      : (() => {
          const providerID = textOf(modelRecord.providerID)
          const id = textOf(modelRecord.id)
          return providerID === undefined || id === undefined ? undefined : { providerID, id }
        })()
  return {
    title,
    ...(agent === undefined ? {} : { agent }),
    ...(model === undefined ? {} : { model }),
    metadata,
  }
}

function sessionIDOf(rawInput: unknown): string | undefined {
  return textOf(recordOf(rawInput)?.sessionID)
}

function textPayloadOf(rawInput: unknown): { readonly sessionID: string; readonly text: string } | undefined {
  const record = recordOf(rawInput)
  const sessionID = sessionIDOf(rawInput)
  const text = textOf(record?.text)
  return sessionID === undefined || text === undefined ? undefined : { sessionID, text }
}

export type BtwRpcChannel = {
  readonly dispose: () => Promise<void>
}

export async function createBtwRpcChannel(input: { readonly ctx: BtwServerContext }): Promise<BtwRpcChannel> {
  const { ctx } = input
  const handlers = {
    create: async (rawInput: unknown, callContext: OmoRpcCallContext) => {
      try {
        const btwInput = createInputOf(rawInput)
        if (btwInput === undefined) {
          return callContext.error("unavailable", "omo-btw create input invalid", { message: "invalid input" })
        }
        const directory = ctx.location?.directory
        const info = await ctx.session.create({
          title: btwInput.title,
          ...(btwInput.agent === undefined ? {} : { agent: btwInput.agent }),
          ...(btwInput.model === undefined ? {} : { model: btwInput.model }),
          metadata: { [BTW_SIDE_METADATA_KEY]: btwInput.metadata },
          ...(directory === undefined ? {} : { location: { directory } }),
        })
        return { id: info.id, title: info.title ?? btwInput.title }
      } catch (error) {
        return callContext.error("unavailable", "omo-btw create failed", {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
    prompt: async (rawInput: unknown, callContext: OmoRpcCallContext) => {
      try {
        const payload = textPayloadOf(rawInput)
        if (payload === undefined) {
          return callContext.error("unavailable", "omo-btw prompt input invalid", { message: "invalid input" })
        }
        await admitUserPrompt(ctx, { sessionID: payload.sessionID, text: payload.text })
        return { delivered: true }
      } catch (error) {
        return callContext.error("unavailable", "omo-btw prompt failed", {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
    abort: async (rawInput: unknown, callContext: OmoRpcCallContext) => {
      try {
        const sessionID = sessionIDOf(rawInput)
        if (sessionID === undefined) {
          return callContext.error("unavailable", "omo-btw abort input invalid", { message: "invalid input" })
        }
        const response = await ctx.session.interrupt({ sessionID })
        return { interrupted: response.interrupted }
      } catch (error) {
        return callContext.error("unavailable", "omo-btw abort failed", {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
    remove: async (rawInput: unknown, callContext: OmoRpcCallContext) => {
      try {
        const sessionID = sessionIDOf(rawInput)
        const remove = ctx.session.remove
        if (sessionID === undefined) {
          return callContext.error("unavailable", "omo-btw remove input invalid", { message: "invalid input" })
        }
        if (remove === undefined) return { deleted: false }
        await remove.call(ctx.session, { sessionID })
        return { deleted: true }
      } catch (error) {
        return callContext.error("unavailable", "omo-btw remove failed", {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
  }
  const registration = await ctx.rpc.register(omoBtwContract, handlers)
  return {
    dispose: () => registration.dispose(),
  }
}

export const v2BtwRpcAdapterRegistration: V2AdapterRegistration = {
  id: "v2-btw-rpc",
  register: async ({ ctx, runtime }) => {
    const channel = await createBtwRpcChannel({ ctx: ctx as V2RuntimePluginContext & BtwServerContext })
    runtime.subscriptions?.push({
      stop: () => channel.dispose(),
    })
  },
}
