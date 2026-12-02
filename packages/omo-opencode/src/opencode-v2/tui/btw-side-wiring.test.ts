import { describe, expect, it } from "bun:test"

import { BTW_SIDE_METADATA_KEY } from "../../features/btw-side/metadata"
import { createBtwSideControllerDependencies } from "./btw-side-bridge"
import { registerBtwSideTui } from "./btw-side-wiring"
import {
  captureWarnings,
  createFakeBtwHost,
  drainMicrotasks,
  type FakeBtwHost,
  type FakeBtwSessionSeed,
} from "./btw-side-fake-host"
import type { TuiPollScheduler } from "./toast-poller"
import type { TuiSetupContext } from "./tui-context-types"

// The V2 btw-side TUI wiring (plan task 39) driven over the fake host: start,
// pick, escape return, adoption guard refusal and removal. The state machine
// itself is the reused V1 controller; these tests pin the V2 seam (keymap
// layer commands, prompt.footer slot, ctx.data observation, omo-btw rpc).

const PARENT_METADATA = {
  [BTW_SIDE_METADATA_KEY]: { version: 1, parent_session_id: "ses_parent", boundary_message_id: "msg_parent_done" },
}

function seedParent(): FakeBtwSessionSeed {
  return {
    id: "ses_parent",
    title: "Implement BTW",
    agent: "sisyphus",
    model: { providerID: "openai", id: "gpt-5.4" },
    messages: [
      { type: "user", id: "msg_parent_user" },
      { type: "assistant", id: "msg_parent_done", completed: true },
      { type: "assistant", id: "msg_parent_partial" },
    ],
  }
}

function seedSide(parentSessionID = "ses_parent"): FakeBtwSessionSeed {
  return {
    id: "ses_side",
    title: "BTW · Implement BTW",
    metadata: {
      [BTW_SIDE_METADATA_KEY]: {
        version: 1,
        parent_session_id: parentSessionID,
        boundary_message_id: "msg_parent_done",
      },
    },
  }
}

type MutableSeed = { -readonly [Key in keyof FakeBtwSessionSeed]: FakeBtwSessionSeed[Key] }

function withSlotCounter(host: FakeBtwHost, registrations: unknown[]): TuiSetupContext {
  const ui = host.context.ui
  if (ui?.slot === undefined) return host.context
  const baseSlot = ui.slot
  return {
    ...host.context,
    ui: {
      ...ui,
      slot: (claim) => {
        registrations.push(claim)
        return baseSlot(claim)
      },
    },
  }
}

function manualScheduler(): {
  readonly scheduler: TuiPollScheduler
  readonly tick: () => Promise<void>
  readonly pending: () => number
} {
  const timers: Array<{ callback: () => void | Promise<void>; cancelled: boolean }> = []
  return {
    scheduler: {
      setTimeout: (callback) => {
        const timer = { callback, cancelled: false }
        timers.push(timer)
        return () => {
          timer.cancelled = true
        }
      },
    },
    tick: async () => {
      for (const timer of timers.splice(0)) {
        if (!timer.cancelled) await timer.callback()
      }
    },
    pending: () => timers.filter((timer) => !timer.cancelled).length,
  }
}

function startModule(
  host: FakeBtwHost,
  registrations?: unknown[],
  options?: { readonly scheduler?: TuiPollScheduler },
): (() => void) | undefined {
  const context = registrations === undefined ? host.context : withSlotCounter(host, registrations)
  const cleanup = registerBtwSideTui(context, { showOmoToast: () => undefined }, options)
  expect(typeof cleanup, "the module register returns a cleanup").toBe("function")
  return cleanup
}

function rpcInputs(host: FakeBtwHost, method: string): Array<Record<string, unknown>> {
  return host.rpcCalls.filter((call) => call.method === method).map((call) => call.input)
}

describe("registerBtwSideTui (V2 btw-side wiring)", () => {
  it("#given a parent with a completed boundary #when the open command runs with a slash question #then the rpc channel creates and prompts the side and the route follows it", async () => {
    // given
    const host = createFakeBtwHost([seedParent()])
    host.navigateSession("ses_parent")
    startModule(host)

    // when
    await host.runCommand("omo.btw.open", "what changed?")

    // then
    const create = rpcInputs(host, "create")[0] ?? {}
    expect(create.title).toBe("BTW · what changed?")
    expect(create.agent).toBe("sisyphus")
    expect(create.model).toEqual({ providerID: "openai", id: "gpt-5.4" })
    expect(create.metadata).toEqual(PARENT_METADATA)
    const sideID = host.createdSessionIDs[0]
    expect(rpcInputs(host, "prompt")).toEqual([{ sessionID: sideID, text: "what changed?" }])
    expect(host.route()).toEqual({ type: "session", sessionID: sideID })
    expect(host.renderFooter("ses_parent")).toBe("BTW retained · ctrl+/ picker")
    expect(host.renderFooter(sideID)).toContain("esc esc return · ctrl+/ picker · ctrl+c delete")
  })

  it("#given the rpc create fails #when the open command runs #then the parent draft state stays and the failure toast appears", async () => {
    // given
    const host = createFakeBtwHost([seedParent()])
    host.navigateSession("ses_parent")
    startModule(host)
    host.failRpc.value = true

    // when
    await host.runCommand("omo.btw.open", "keep me")

    // then
    expect(host.rpcCalls.some((call) => call.method === "prompt")).toBe(false)
    expect(host.route()).toEqual({ type: "session", sessionID: "ses_parent" })
    expect(host.shown).toContainEqual({ message: "Unable to start BTW.", variant: "warning" })
  })

  it("#given a retained side #when the bare open command picks it from the dialog #then the route moves to that side", async () => {
    // given
    const host = createFakeBtwHost([seedParent(), seedSide()])
    host.navigateSession("ses_parent")
    startModule(host)

    // when
    const opened = host.runCommand("omo.btw.open")
    await drainMicrotasks()
    host.respondDialog("session:ses_side")
    await opened

    // then
    expect(host.lastDialogOptions?.title).toBe("BTW conversations")
    expect(host.lastDialogOptions?.options.map((option) => option.value)).toEqual([
      "session:ses_parent",
      "session:ses_side",
      "new:ses_parent",
    ])
    expect(host.route()).toEqual({ type: "session", sessionID: "ses_side" })
    expect(host.rpcCalls.some((call) => call.method === "create")).toBe(false)
  })

  it("#given an idle visible side #when escape runs twice #then the second press returns to the parent", async () => {
    // given
    const host = createFakeBtwHost([seedParent(), seedSide()])
    host.navigateSession("ses_side")
    startModule(host)
    host.renderFooter("ses_side")
    await drainMicrotasks()

    // when
    await host.runCommand("omo.btw.escape-return", undefined, { name: "escape", eventType: "press" })
    await host.runCommand("omo.btw.escape-return", undefined, { name: "escape", eventType: "press" })

    // then
    expect(host.route()).toEqual({ type: "session", sessionID: "ses_parent" })
  })

  it("#given a busy visible side #when escape runs twice #then the host escape handling is left alone", async () => {
    // given
    const host = createFakeBtwHost([seedParent(), { ...seedSide(), status: "running" as const }])
    host.navigateSession("ses_side")
    startModule(host)
    host.renderFooter("ses_side")
    await drainMicrotasks()

    // when
    await host.runCommand("omo.btw.escape-return", undefined, { name: "escape", eventType: "press" })
    await host.runCommand("omo.btw.escape-return", undefined, { name: "escape", eventType: "press" })

    // then
    expect(host.route()).toEqual({ type: "session", sessionID: "ses_side" })
  })

  it("#given a side whose parent is missing #when the footer renders #then the adoption is refused, the footer stays removed and the refusal reason is logged", async () => {
    // given
    const host = createFakeBtwHost([seedSide("ses_gone")])
    host.navigateSession("ses_side")
    startModule(host)

    // when
    const warnings = await captureWarnings(() => host.renderFooter("ses_side"))

    // then
    expect(host.renderFooter("ses_side")).toBeUndefined()
    const refusal = warnings.find((line) => line.startsWith("[opencode-v2:btw-side] adoption refused "))
    expect(refusal, "the refusal is logged").toBeDefined()
    const payload = JSON.parse((refusal ?? "").slice("[opencode-v2:btw-side] adoption refused ".length)) as Record<
      string,
      unknown
    >
    expect(payload.sessionID).toBe("ses_side")
    expect(payload.parentSessionID).toBe("ses_gone")
    expect(payload.reason).toBe("parent_missing")
    expect(host.rpcCalls).toEqual([])
  })

  it("#given the close command #when the visible side is open #then the rpc channel aborts and removes it and the route returns", async () => {
    // given
    const host = createFakeBtwHost([seedParent()])
    host.navigateSession("ses_parent")
    startModule(host)
    await host.runCommand("omo.btw.open", "close me later")
    const sideID = host.createdSessionIDs[0]

    // when
    await host.runCommand("omo.btw.close")

    // then
    expect(rpcInputs(host, "abort")).toEqual([{ sessionID: sideID }])
    expect(rpcInputs(host, "remove")).toEqual([{ sessionID: sideID }])
    expect(host.route()).toEqual({ type: "session", sessionID: "ses_parent" })
    expect(host.renderFooter(sideID)).toBeUndefined()
  })

  it("#given an open side #when its parent session is deleted #then the side is detached through the rpc channel with the detach toast", async () => {
    // given
    const host = createFakeBtwHost([seedParent()])
    host.navigateSession("ses_parent")
    startModule(host)
    await host.runCommand("omo.btw.open", "detach me")
    const sideID = host.createdSessionIDs[0]

    // when
    host.fireSessionDeleted("ses_parent")
    await drainMicrotasks()

    // then
    expect(rpcInputs(host, "remove")).toEqual([{ sessionID: sideID }])
    expect(host.shown).toContainEqual({
      message: "BTW detached because its main session was deleted.",
      variant: "warning",
    })
    expect(host.renderFooter(sideID)).toBeUndefined()
  })

  it("#given a host without keymap, slot or data members #when the module registers #then it degrades with one registered:false line", async () => {
    // given
    const warnings = await captureWarnings(() => {
      const cleanup = registerBtwSideTui({}, { showOmoToast: () => undefined })
      cleanup?.()
    })

    // then
    const outcomes = warnings.filter((line) => line.startsWith("[opencode-v2:tui] btw-side "))
    expect(outcomes).toHaveLength(1)
    const payload = JSON.parse(outcomes[0].slice("[opencode-v2:tui] btw-side ".length)) as Record<string, unknown>
    expect(payload.registered).toBe(false)
    expect(typeof payload.reason).toBe("string")
  })

  it("#given a controller state change #when the open command runs #then the footer claim is replaced and the fresh label renders", async () => {
    // given
    const host = createFakeBtwHost([seedParent()])
    host.navigateSession("ses_parent")
    const registrations: unknown[] = []
    startModule(host, registrations)
    const firstClaim = registrations[0]

    // when
    await host.runCommand("omo.btw.open", "what changed?")
    await drainMicrotasks()

    // then
    expect(registrations.length).toBeGreaterThan(1)
    expect(registrations.at(-1)).not.toBe(firstClaim)
    expect(host.slotClaims).toHaveLength(1)
    expect(host.renderFooter("ses_parent")).toBe("BTW retained · ctrl+/ picker")
  })

  it("#given a stable open side #when the footer renders and navigation runs without a state change #then zero re-registrations happen", async () => {
    // given
    const host = createFakeBtwHost([seedParent(), seedSide()])
    host.navigateSession("ses_side")
    const { scheduler } = manualScheduler()
    const registrations: unknown[] = []
    startModule(host, registrations, { scheduler })
    host.renderFooter("ses_side")
    await drainMicrotasks()
    const settled = registrations.length

    // when
    host.renderFooter("ses_side")
    await drainMicrotasks()

    // then
    expect(registrations.length).toBe(settled)
  })

  it("#given an open side #when the parent status changes and the poll ticks #then the claim re-registers once with the fresh status", async () => {
    // given
    const parent: MutableSeed = seedParent()
    const host = createFakeBtwHost([parent, seedSide()])
    host.navigateSession("ses_side")
    const { scheduler, tick } = manualScheduler()
    const registrations: unknown[] = []
    const cleanup = startModule(host, registrations, { scheduler })
    host.renderFooter("ses_side")
    await drainMicrotasks()
    const settled = registrations.length

    // when
    parent.status = "running"
    await tick()

    // then
    expect(registrations.length).toBe(settled + 1)
    expect(host.renderFooter("ses_side")).toContain("main working")
    await tick()
    expect(registrations.length).toBe(settled + 1)
    cleanup?.()
  })

  it("#given a disposed module #when the parent changes and the poll ticks #then no re-registration happens", async () => {
    // given
    const parent: MutableSeed = seedParent()
    const host = createFakeBtwHost([parent, seedSide()])
    host.navigateSession("ses_side")
    const { scheduler, tick, pending } = manualScheduler()
    const registrations: unknown[] = []
    const cleanup = startModule(host, registrations, { scheduler })
    host.renderFooter("ses_side")
    await drainMicrotasks()
    const settled = registrations.length

    // when
    cleanup?.()
    expect(pending()).toBe(0)
    parent.status = "running"
    await tick()

    // then
    expect(registrations.length).toBe(settled)
  })

  it("#given no requestRender injection #when the bridge builds controller dependencies #then requestRender stays a no-op", () => {
    // given / when
    const dependencies = createBtwSideControllerDependencies({ context: {} })

    // then
    expect(dependencies.requestRender()).toBeUndefined()
  })
})
