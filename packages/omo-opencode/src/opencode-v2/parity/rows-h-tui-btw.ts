import { expect } from "./bun-test-shim"

import { BTW_SIDE_METADATA_KEY } from "../../features/btw-side/metadata"
import { registerBtwSideTui } from "../tui/btw-side-wiring"
import {
  createFakeBtwHost,
  drainMicrotasks,
  type FakeBtwHost,
  type FakeBtwSessionSeed,
} from "../tui/btw-side-fake-host"
import { defineGroup, type ParityRow } from "./rows"

// Wave-5 H-TUI btw rows (plan task 39): the btw-side V2 TUI module driven
// end to end over the fake host - start through the omo-btw rpc channel,
// the dialog picker, the keymap-layer double escape, the adoption refusal
// with the V1 refusal reason logged, and the removal path. GAP-9 btw-side;
// maps IS-9 (the H-TUI group).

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

function seedSide(parentSessionID: string): FakeBtwSessionSeed {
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

function startBtwModule(host: FakeBtwHost): void {
  const cleanup = registerBtwSideTui(host.context, { showOmoToast: () => undefined })
  expect(typeof cleanup).toBe("function")
}

function rpcInputsOf(host: FakeBtwHost, method: string): Array<Record<string, unknown>> {
  return host.rpcCalls.filter((call) => call.method === method).map((call) => call.input)
}

async function checkBtwStart(): Promise<void> {
  const host = createFakeBtwHost([seedParent()])
  host.navigateSession("ses_parent")
  startBtwModule(host)
  await host.runCommand("omo.btw.open", "what changed?")
  const create = rpcInputsOf(host, "create")[0] ?? {}
  expect(create.title).toBe("BTW · what changed?")
  expect(create.metadata).toEqual({
    [BTW_SIDE_METADATA_KEY]: { version: 1, parent_session_id: "ses_parent", boundary_message_id: "msg_parent_done" },
  })
  const sideID = host.createdSessionIDs[0]
  expect(rpcInputsOf(host, "prompt")).toEqual([{ sessionID: sideID, text: "what changed?" }])
  expect(host.route()).toEqual({ type: "session", sessionID: sideID })
}

async function checkBtwPicker(): Promise<void> {
  const host = createFakeBtwHost([seedParent(), seedSide("ses_parent")])
  host.navigateSession("ses_parent")
  startBtwModule(host)
  const opened = host.runCommand("omo.btw.open")
  await drainMicrotasks()
  host.respondDialog("session:ses_side")
  await opened
  expect(host.route()).toEqual({ type: "session", sessionID: "ses_side" })
  expect(host.rpcCalls.some((call) => call.method === "create")).toBe(false)
}

async function checkBtwEscapeReturn(): Promise<void> {
  const host = createFakeBtwHost([seedParent(), seedSide("ses_parent")])
  host.navigateSession("ses_side")
  startBtwModule(host)
  host.renderFooter("ses_side")
  await drainMicrotasks()
  await host.runCommand("omo.btw.escape-return", undefined, { name: "escape", eventType: "press" })
  await host.runCommand("omo.btw.escape-return", undefined, { name: "escape", eventType: "press" })
  expect(host.route()).toEqual({ type: "session", sessionID: "ses_parent" })
}

async function checkBtwAdoptionRefused(): Promise<void> {
  const host = createFakeBtwHost([seedSide("ses_gone")])
  host.navigateSession("ses_side")
  startBtwModule(host)
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...values: unknown[]) => {
    warnings.push(values.map((value) => String(value)).join(" "))
  }
  try {
    host.renderFooter("ses_side")
    await drainMicrotasks()
  } finally {
    console.warn = originalWarn
  }
  expect(host.renderFooter("ses_side")).toBeUndefined()
  const refusal = warnings.find((line) => line.startsWith("[opencode-v2:btw-side] adoption refused "))
  expect(refusal).toBeDefined()
  const payload = JSON.parse((refusal ?? "").slice("[opencode-v2:btw-side] adoption refused ".length)) as Record<
    string,
    unknown
  >
  expect(payload.reason).toBe("parent_missing")
  expect(host.rpcCalls).toEqual([])
}

async function checkBtwRemoval(): Promise<void> {
  const host = createFakeBtwHost([seedParent()])
  host.navigateSession("ses_parent")
  startBtwModule(host)
  await host.runCommand("omo.btw.open", "close me later")
  const sideID = host.createdSessionIDs[0]
  await host.runCommand("omo.btw.close")
  expect(rpcInputsOf(host, "abort")).toEqual([{ sessionID: sideID }])
  expect(rpcInputsOf(host, "remove")).toEqual([{ sessionID: sideID }])
  expect(host.route()).toEqual({ type: "session", sessionID: "ses_parent" })
}

export const hTuiBtwRows: ParityRow[] = defineGroup("H-TUI-BTW", [
  {
    suffix: "START",
    title:
      "the btw open command creates and prompts the side session through the omo-btw rpc channel and follows the route (plan task 39)",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkBtwStart,
  },
  {
    suffix: "PICKER",
    title:
      "the btw picker adopts the retained catalog and the dialog selection navigates without creating a session (plan task 39)",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkBtwPicker,
  },
  {
    suffix: "ESCAPE-RETURN",
    title: "the keymap layer escape command returns from an idle visible side on the second press (plan task 39)",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkBtwEscapeReturn,
  },
  {
    suffix: "ADOPTION-REFUSED",
    title:
      "a side whose parent fails the V1 validator rules is refused, the footer stays removed and the V1 refusal reason is logged (plan task 39)",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkBtwAdoptionRefused,
  },
  {
    suffix: "REMOVAL",
    title:
      "closing the visible side aborts and removes it through the rpc channel and returns to the parent (plan task 39)",
    kind: "hermetic",
    is: ["IS-9"],
    wave: 5,
    status: "checked",
    check: checkBtwRemoval,
  },
])
