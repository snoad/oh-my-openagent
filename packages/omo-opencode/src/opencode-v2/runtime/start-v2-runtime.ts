import type { Hooks } from "@opencode-ai/plugin"

import { createPluginModule } from "../../testing/create-plugin-module"
import type { PluginModuleDeps } from "../../testing/create-plugin-module"
import { createV2ClientShim } from "../client/v2-client-shim"
import type { V1ClientShimSurface } from "../client/v1-client-surface"
import type { V2ShimContext } from "../client/shim-context"
import { v2AdapterRegistrations } from "./adapters"
import { stopV2Runtime, type V2Runtime } from "./stop-v2-runtime"
import {
  activeV2Runtimes,
  createRuntimeDeps,
  defaultV2EngineSideEffects,
  type V2EngineOverrideDeps,
  type V2EngineSideEffects,
  releaseV2ProcessDep,
  type V2RuntimeTracker,
} from "./v2-runtime-deps"
import { createFirstSessionGate, realV2RuntimeClock, type V2RuntimeClock } from "./first-session-gate"
import { createFirstSessionChurnTracker } from "./first-session-churn-tracker"
import { createFirstSessionModelGate } from "./first-session-model-gate"
import { wireFirstSessionRegistryObserver } from "./first-session-registry-observer"
import type { V2ListedPlugin } from "./v2-plugin-identity"

// startV2Runtime (plan task 13): boots the real V1 engine inside an OpenCode
// 2 host. Builds the task-12 client shim over the OpenCode 2 ctx, resolves
// the plugin list for duplicate detection, merges the D-9 dependency
// overrides under any caller-provided engine deps, starts the engine with
// the location directory and the shim, applies the adapter registrations and
// returns the runtime record. A module-level active-runtime map keyed by
// ctx.location.directory guards double starts: a second setup for the same
// location stops the previous runtime first, which is what a host reload
// does; a different location starts a second engine over the shared
// process-wide dependencies.

export type V2RuntimeContext = {
  readonly location: { readonly directory: string }
  readonly plugin: {
    readonly list: (input?: {
      readonly location?: { readonly directory?: string }
    }) => Promise<{ readonly data: readonly V2ListedPlugin[] }>
  }
}

export type V2RuntimePluginContext = V2RuntimeContext & V2ShimContext

export type V2EngineStartInput = {
  readonly directory: string
  readonly client: V1ClientShimSurface
  readonly serverUrl: undefined
}

export type V2EngineHooks = Hooks & { readonly dispose?: () => Promise<void> }

export type V2EngineServer = (input: V2EngineStartInput, options?: Record<string, unknown>) => Promise<V2EngineHooks>

export type V2EngineModule = {
  readonly id?: string
  readonly server: V2EngineServer
}

export type V2RuntimeDeps = {
  readonly engineFactory?: (overrides: V2EngineOverrideDeps) => V2EngineModule
  readonly engineDeps?: Partial<PluginModuleDeps>
  readonly sideEffects?: Partial<V2EngineSideEffects>
  readonly listPlugins?: (ctx: V2RuntimeContext) => Promise<readonly V2ListedPlugin[]>
  readonly clock?: V2RuntimeClock
}

// The gate bounds: the churn window comfortably exceeds the observed host tool-registry init (CI: ~2.8 s after
// server start); the hold bound exceeds the slowest observed activation (11.1 s, CI push run) with margin.
const FIRST_SESSION_CHURN_WINDOW_MS = 15_000
const FIRST_SESSION_HOLD_BOUND_MS = 30_000

const defaultEngineFactory: NonNullable<V2RuntimeDeps["engineFactory"]> = (overrides) => {
  const module = createPluginModule(overrides)
  return { id: module.id, server: module.server as unknown as V2EngineServer }
}

async function listPluginsOf(ctx: V2RuntimeContext): Promise<readonly V2ListedPlugin[]> {
  const envelope = await ctx.plugin.list({ location: { directory: ctx.location.directory } })
  return envelope.data
}

async function startEngine(module: V2EngineModule, ctx: V2RuntimePluginContext): Promise<V2EngineHooks> {
  const shim = createV2ClientShim(ctx)
  return module.server({ directory: ctx.location.directory, client: shim, serverUrl: undefined }, {})
}

// Phase-tagged boot failures. The setup retry may only retry a failure from
// the engine start phase, where nothing has registered through the ctx yet;
// an adapter-phase failure leaves ctx-side registrations (session hooks,
// editor transforms) whose cleanup the plugin cannot guarantee, so it
// propagates without a retry and the host records the failed activation.
export class V2EngineStartPhaseError extends Error {
  readonly cause: unknown
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`v2 engine start failed: ${detail}`)
    this.cause = cause
  }
}

export class V2AdapterPhaseError extends Error {
  readonly cause: unknown
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`v2 adapter registration failed: ${detail}`)
    this.cause = cause
  }
}

export async function startV2Runtime(ctx: V2RuntimePluginContext, deps: V2RuntimeDeps = {}): Promise<V2Runtime> {
  const directory = ctx.location.directory
  const previous = activeV2Runtimes.get(directory)
  if (previous !== undefined) await stopV2Runtime(previous)
  let pluginList: readonly V2ListedPlugin[] = []
  try {
    pluginList = deps.listPlugins !== undefined ? await deps.listPlugins(ctx) : await listPluginsOf(ctx)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.warn(`[opencode-v2] plugin list unavailable, skipping duplicate detection: ${detail}`)
  }
  const tracker: V2RuntimeTracker = { releasedDeps: new Set(), sharedHandles: [] }
  const overrides = createRuntimeDeps(deps.engineDeps ?? {}, {
    pluginList,
    sideEffects: { ...defaultV2EngineSideEffects, ...deps.sideEffects },
    tracker,
  })
  const engineFactory = deps.engineFactory ?? defaultEngineFactory
  let engine: V2EngineHooks
  try {
    engine = await startEngine(engineFactory(overrides), ctx)
  } catch (error) {
    // The staged init may have acquired process-wide deps before it threw;
    // release what this attempt holds so a retry starts from a clean record.
    for (const name of tracker.releasedDeps) await releaseV2ProcessDep(name)
    throw new V2EngineStartPhaseError(error)
  }
  const runtime: V2Runtime = {
    directory,
    engine,
    tracker,
    abort: new AbortController(),
    subscriptions: [],
    stopped: false,
    stop: () => stopV2Runtime(runtime),
  }
  const clock = deps.clock ?? realV2RuntimeClock
  const churn = createFirstSessionChurnTracker(clock)
  runtime.firstSessionChurnTracker = churn
  const gate = createFirstSessionGate({
    clock,
    churnWindowMs: FIRST_SESSION_CHURN_WINDOW_MS,
    holdBoundMs: FIRST_SESSION_HOLD_BOUND_MS,
  })
  runtime.firstSessionGate = gate
  runtime.firstSessionModelGate = createFirstSessionModelGate({ clock, ctx, churn })
  wireFirstSessionRegistryObserver({ clock, ctx, gate, runtime, churn })
  activeV2Runtimes.set(directory, runtime)
  try {
    for (const registration of v2AdapterRegistrations) {
      await registration.register({ ctx, runtime })
    }
    // The plugin reports active only after the plan source drained its startup
    // recompute chain to a fixed point: a mid-boot config change arms a
    // debounced recompute that would otherwise land after setup returned, and
    // the first admitted session then reads a mid-settlement plan (CI run
    // 46070504361: the first session's request missed the patch and task tools
    // until a later recompute settled the chain).
    if (runtime.planSource !== undefined) {
      await runtime.planSource.settle()
      // One post-init recompute, awaited: the host's async tool-registry init
      // may have landed after the startup chain and wiped the plugin's editor
      // registrations; the tool step's unconditional apply restores them. The
      // host releases its request hold the moment setup resolves, so the
      // restore must complete before that, not land debounced afterwards.
      await runtime.planSource.recompute()
      // The restore pass only detects a wipe (the loss report); its re-apply
      // is armed as a debounced follow-up. Setup may not resolve until that
      // follow-up drained too, or the released hold admits the first session
      // into the wiped window (CI run 14aa821f: admitted 02:38:58.129 between
      // the wipe at 58.09 and the restore at 58.23+; served without plugin
      // tools on the host fallback model).
      await runtime.planSource.settle()
    }
  } catch (error) {
    // The same cleanup a stop performs for this runtime: the engine's dispose,
    // the subscriptions, the tracker deps. The ctx-side registrations the
    // adapters already made are not retryable-clean, so the caller must not
    // retry an adapter-phase failure.
    gate.setupFailed(error)
    await stopV2Runtime(runtime)
    throw new V2AdapterPhaseError(error)
  }
  gate.setupComplete()
  return runtime
}
