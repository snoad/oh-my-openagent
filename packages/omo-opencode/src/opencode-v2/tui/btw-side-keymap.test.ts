import { describe, expect, it } from "bun:test"

import { BTW_SIDE_METADATA_KEY } from "../../features/btw-side/metadata"
import { createBtwSideController } from "../../features/btw-side/tui-controller"
import type { BtwSideControllerDependencies, BtwPromptRef } from "../../features/btw-side/tui-controller-types"
import { btwSideKeymapLayer, createBtwEscapeMachine, registerBtwSideKeymap } from "./btw-side-keymap"
import type { FakeBtwKeymapLayer } from "./btw-side-fake-host"

// The V2 keymap layer factory (plan task 39): the pinned host evaluates the
// factory as a pure function, so the same handlers must produce the same
// command shapes; the run closures dispatch to the handlers; and the escape
// machine keeps the V1 double-escape semantics with an injected clock.

function promptRef(input: string): BtwPromptRef {
  let current = input
  return {
    hasAttachments: false,
    get input() {
      return current
    },
    set(next) {
      current = next
    },
    submit: () => undefined,
  }
}

function createTestController(): ReturnType<typeof createBtwSideController> {
  let currentSessionID = "ses_parent"
  const dependencies: BtwSideControllerDependencies = {
    getCurrentSessionID: () => currentSessionID,
    getSession: (sessionID) =>
      sessionID === "ses_parent" ? { id: "ses_parent", title: "Implement BTW", agent: "sisyphus" } : undefined,
    getMessages: (sessionID) =>
      sessionID === "ses_parent"
        ? [
            { info: { id: "msg_user", role: "user" } },
            { info: { id: "msg_done", role: "assistant", time: { completed: 2 } } },
          ]
        : [],
    createSession: async () => ({ id: "ses_side", title: "BTW" }),
    navigateSession: (sessionID) => {
      currentSessionID = sessionID
    },
    abortSession: async () => undefined,
    deleteSession: async () => undefined,
    showToast: () => undefined,
    requestRender: () => undefined,
  }
  return createBtwSideController(dependencies)
}

function commandShapes(layer: FakeBtwKeymapLayer): Array<Record<string, unknown>> {
  return (layer.commands ?? []).map((command) => ({
    id: command.id,
    title: command.title,
    group: command.group,
    enabled: typeof command.enabled === "function" ? command.enabled() : command.enabled,
    bind: command.bind,
    palette: command.palette,
    slashName: command.slash?.name,
    slashAliases: command.slash?.aliases,
    slashArguments: command.slash?.arguments,
  }))
}

describe("btwSideKeymapLayer", () => {
  it("#given the same handlers #when the factory runs twice #then the layer shape is identical and pure", () => {
    // given
    const handlers = {
      open: async () => undefined,
      openPicker: async () => undefined,
      close: async () => undefined,
      escape: () => false,
      canClose: () => true,
    }

    // when
    const first = btwSideKeymapLayer(handlers)
    const second = btwSideKeymapLayer(handlers)

    // then
    expect(commandShapes(first)).toEqual(commandShapes(second))
    expect(first.priority).toBe(20_000)
    expect((first.commands ?? []).map((command) => command.id)).toEqual([
      "omo.btw.open",
      "omo.btw.toggle",
      "omo.btw.close",
      "omo.btw.escape-return",
    ])
  })

  it("#given the layer commands #when each run dispatches #then the matching handler receives the payload", async () => {
    // given
    const opened: Array<string | undefined> = []
    let pickerOpened = 0
    let closed = 0
    const escaped: unknown[] = []
    const layer = btwSideKeymapLayer({
      open: async (question) => {
        opened.push(question)
      },
      openPicker: async () => {
        pickerOpened += 1
      },
      close: async () => {
        closed += 1
      },
      escape: (event) => {
        escaped.push(event)
        return true
      },
      canClose: () => true,
    })
    const commandByID = new Map((layer.commands ?? []).map((command) => [command.id ?? "", command]))

    // when
    const openResult = await commandByID.get("omo.btw.open")?.run("what changed?", { name: "enter" })
    await commandByID.get("omo.btw.toggle")?.run()
    await commandByID.get("omo.btw.close")?.run()
    const escapeResult = await commandByID.get("omo.btw.escape-return")?.run(undefined, {
      name: "escape",
      eventType: "press",
    })

    // then
    expect(openResult).toBeUndefined()
    expect(opened).toEqual(["what changed?"])
    expect(pickerOpened).toBe(1)
    expect(closed).toBe(1)
    expect(escaped).toEqual([{ name: "escape", eventType: "press" }])
    expect(escapeResult).toBe(false)
  })
})

describe("createBtwEscapeMachine", () => {
  function idleMachine(
    now: () => number,
    returnToParent: () => void,
    idle: () => boolean = () => true,
    dialogOpen: () => boolean = () => false,
  ) {
    return createBtwEscapeMachine({
      now,
      isCurrentSideIdle: idle,
      isDialogOpen: dialogOpen,
      returnToParent,
    })
  }

  it("#given an idle side #when two presses land within the window #then the second fires once", () => {
    // given
    let now = 0
    let returns = 0
    const machine = idleMachine(
      () => now,
      () => {
        returns += 1
      },
    )

    // when
    const first = machine.key({ name: "escape", eventType: "press" })
    now = 500
    const second = machine.key({ name: "escape", eventType: "press" })

    // then
    expect(first).toBe(false)
    expect(second).toBe(true)
    expect(returns).toBe(1)
  })

  it("#given the first escape expired #when a fresh pair is pressed #then only the later pair fires", () => {
    // given
    let now = 0
    let returns = 0
    const machine = idleMachine(
      () => now,
      () => {
        returns += 1
      },
    )
    machine.key({ name: "escape", eventType: "press" })

    // when
    now = 1_001
    const expiredPair = machine.key({ name: "escape", eventType: "press" })
    now = 1_100
    const freshPair = machine.key({ name: "escape", eventType: "press" })

    // then
    expect(expiredPair).toBe(false)
    expect(freshPair).toBe(true)
    expect(returns).toBe(1)
  })

  it("#given a busy side #when the press arrives #then the busy press does not start a pair", () => {
    // given
    let now = 0
    let returns = 0
    let idle = false
    const machine = idleMachine(
      () => now,
      () => {
        returns += 1
      },
      () => idle,
    )

    // when
    machine.key({ name: "escape", eventType: "press" })
    idle = true
    const afterBusy = machine.key({ name: "escape", eventType: "press" })
    now = 10
    const completedPair = machine.key({ name: "escape", eventType: "press" })

    // then
    expect(afterBusy).toBe(false)
    expect(completedPair).toBe(true)
    expect(returns).toBe(1)
  })

  it("#given an open dialog #when the press arrives #then the dialog press does not start a pair", () => {
    // given
    let now = 0
    let returns = 0
    let dialogOpen = true
    const machine = idleMachine(
      () => now,
      () => {
        returns += 1
      },
      () => true,
      () => dialogOpen,
    )

    // when
    machine.key({ name: "escape", eventType: "press" })
    dialogOpen = false
    const afterDialog = machine.key({ name: "escape", eventType: "press" })
    now = 10
    const completedPair = machine.key({ name: "escape", eventType: "press" })

    // then
    expect(afterDialog).toBe(false)
    expect(completedPair).toBe(true)
    expect(returns).toBe(1)
  })

  it("#given an intervening non-escape key #when the next escape arrives #then the stale pair never fires", () => {
    // given
    let now = 0
    let returns = 0
    const machine = idleMachine(
      () => now,
      () => {
        returns += 1
      },
    )

    // when
    machine.key({ name: "escape", eventType: "press" })
    machine.key({ name: "a", eventType: "press" })
    const stalePair = machine.key({ name: "escape", eventType: "press" })
    now = 10
    const freshPair = machine.key({ name: "escape", eventType: "press" })

    // then
    expect(stalePair).toBe(false)
    expect(freshPair).toBe(true)
    expect(returns).toBe(1)
  })

  it("#given a held escape repeat #when the next press arrives #then the repeat reset the pair", () => {
    // given
    let now = 0
    let returns = 0
    const machine = idleMachine(
      () => now,
      () => {
        returns += 1
      },
    )

    // when
    machine.key({ name: "escape", eventType: "press" })
    machine.key({ name: "escape", eventType: "repeat" })
    const afterRepeat = machine.key({ name: "escape", eventType: "press" })
    now = 10
    const freshPair = machine.key({ name: "escape", eventType: "press" })

    // then
    expect(afterRepeat).toBe(false)
    expect(freshPair).toBe(true)
    expect(returns).toBe(1)
  })

  it("#given a release between presses #when the second press arrives #then the pending pair survives the release", () => {
    // given
    let now = 0
    let returns = 0
    const machine = idleMachine(
      () => now,
      () => {
        returns += 1
      },
    )

    // when
    machine.key({ name: "escape", eventType: "press" })
    machine.key({ name: "escape", eventType: "release" })
    now = 100
    const fired = machine.key({ name: "escape", eventType: "press" })

    // then
    expect(fired).toBe(true)
    expect(returns).toBe(1)
  })
})

describe("registerBtwSideKeymap", () => {
  it("#given a layer registrar #when the registration runs #then the factory is handed to keymap.layer and the escape reset is exposed", () => {
    // given
    const controller = createTestController()
    const registered: FakeBtwKeymapLayer[] = []
    const registration = registerBtwSideKeymap({
      layer: (factory) => {
        registered.push(factory())
      },
      controller,
      isDialogOpen: () => false,
      isCurrentSideIdle: () => true,
      openBtw: async () => undefined,
      openPicker: async () => undefined,
    })

    // then
    expect(registration.layerRegistered).toBe(true)
    expect(registered).toHaveLength(1)
    expect(registered[0]?.commands?.map((command) => command.id)).toContain("omo.btw.open")

    // when
    registration.resetEscapeSequence()

    // then the reset is a callable no-op on a fresh machine
    expect(registration.layerRegistered).toBe(true)
  })

  it("#given no keymap on the host #when the registration runs #then it reports the missing layer and stays callable", () => {
    // given
    const controller = createTestController()

    // when
    const registration = registerBtwSideKeymap({
      layer: undefined,
      controller,
      isDialogOpen: () => false,
      isCurrentSideIdle: () => true,
      openBtw: async () => undefined,
      openPicker: async () => undefined,
    })

    // then
    expect(registration.layerRegistered).toBe(false)
    registration.resetEscapeSequence()
    expect(controller.side("ses_side")).toBeUndefined()
    expect(controller.startFromPrompt).toBeDefined()
    expect((controller.sides() as unknown[]).length).toBe(0)
    expect(BTW_SIDE_METADATA_KEY).toBe("omo_btw_side")
  })
})
