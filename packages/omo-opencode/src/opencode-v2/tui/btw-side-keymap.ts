import type { createBtwSideController } from "../../features/btw-side/tui-controller"
import type { BtwKeymapCommandView, BtwKeymapLayerView } from "./btw-side-types"

// The V2 keymap layer of the btw-side port (plan task 39), replacing the V1
// features/btw-side/tui-keymap.ts. V1 intercepted renderer._internalKeyInput
// keypress, renderer.stdin data bytes and keymap.intercept raw sequences and
// registered {key,cmd} binding layers; the pinned 2.4.1 context offers
// exactly one seam, context.keymap.layer(factory) with commands that carry
// bind/palette/slash (context.d.ts L343-420). The double-escape state machine
// is re-implemented with the V1 semantics (press-only escape, 1000 ms window,
// repeat/other-key/dialog/busy reset) because the V1 module is typed against
// the @opentui KeyInputContext whose KeyEvent class has private fields a
// structural V2 dispatch cannot construct without unsafe casts. What has no
// V2 counterpart (recorded under LIM-4): consuming the firing key, the raw
// stdin byte path, clearPendingSequence, the prompt-content accessor behind
// the V1 inline enter interception (replaced by the btw slash command) and
// the foreign dialog-open accessor (the machine sees only this module's own
// picker state).

type BtwSideController = ReturnType<typeof createBtwSideController>

const DOUBLE_ESCAPE_MAX_INTERVAL_MS = 1_000

export type BtwEscapeMachine = {
  key(event: unknown): boolean
  reset(): void
}

export function createBtwEscapeMachine(input: {
  readonly now?: () => number
  readonly isCurrentSideIdle: () => boolean
  readonly isDialogOpen: () => boolean
  readonly returnToParent: () => void
}): BtwEscapeMachine {
  const now = input.now ?? Date.now
  let firstEscapeAt: number | undefined

  function reset(): void {
    firstEscapeAt = undefined
  }

  function keyFieldsOf(event: unknown): { readonly name: string; readonly eventType: string } | undefined {
    if (typeof event !== "object" || event === null) return undefined
    if (!("name" in event) || !("eventType" in event)) return undefined
    const { name, eventType }: { readonly name?: unknown; readonly eventType?: unknown } = event
    if (typeof name !== "string" || typeof eventType !== "string") return undefined
    return { name, eventType }
  }

  return {
    key(event) {
      const fields = keyFieldsOf(event)
      if (fields === undefined) return false
      if (fields.eventType !== "press" || fields.name !== "escape") {
        if (fields.eventType !== "release") reset()
        return false
      }
      if (input.isDialogOpen() || !input.isCurrentSideIdle()) {
        reset()
        return false
      }
      const pressedAt = now()
      if (firstEscapeAt === undefined || pressedAt - firstEscapeAt > DOUBLE_ESCAPE_MAX_INTERVAL_MS) {
        firstEscapeAt = pressedAt
        return false
      }
      reset()
      input.returnToParent()
      return true
    },
    reset,
  }
}

export type BtwSideKeymapHandlers = {
  open(question: string | undefined): Promise<void>
  openPicker(): Promise<void>
  close(): Promise<void>
  escape(event: unknown): boolean
  canClose(): boolean
}

// The pure layer factory: the same handlers produce the same command shapes,
// evaluated reactively by the pinned host and removed when the plugin
// deactivates. Commands without a title stay out of the discovery UI the way
// the V1 hidden commands did.
export function btwSideKeymapLayer(handlers: BtwSideKeymapHandlers): BtwKeymapLayerView {
  const commands: readonly BtwKeymapCommandView[] = [
    {
      id: "omo.btw.open",
      title: "Start BTW side conversation",
      description: "start a side conversation in an ephemeral session",
      group: "Session",
      palette: true,
      slash: { name: "btw", aliases: ["side"], arguments: true },
      enabled: true,
      run: (input) => handlers.open(typeof input === "string" ? input : undefined),
    },
    {
      id: "omo.btw.toggle",
      enabled: true,
      bind: "ctrl+/",
      run: () => handlers.openPicker(),
    },
    {
      id: "omo.btw.close",
      enabled: () => handlers.canClose(),
      bind: "ctrl+c",
      run: () => handlers.close(),
    },
    {
      id: "omo.btw.escape-return",
      enabled: true,
      bind: "escape",
      run: (_input, event) => {
        handlers.escape(event)
        return false
      },
    },
  ]
  return { priority: 20_000, commands, bindings: [] }
}

export type BtwSideKeymapRegistration = {
  readonly layerRegistered: boolean
  readonly resetEscapeSequence: () => void
}

export function registerBtwSideKeymap(args: {
  readonly layer: ((factory: () => BtwKeymapLayerView) => void) | undefined
  readonly controller: BtwSideController
  readonly isDialogOpen: () => boolean
  readonly isCurrentSideIdle: () => boolean
  readonly openBtw: (question: string | undefined) => Promise<void>
  readonly openPicker: () => Promise<void>
}): BtwSideKeymapRegistration {
  const escapeMachine = createBtwEscapeMachine({
    isCurrentSideIdle: args.isCurrentSideIdle,
    isDialogOpen: args.isDialogOpen,
    returnToParent: () => args.controller.returnToParent(),
  })
  if (args.layer === undefined) {
    return { layerRegistered: false, resetEscapeSequence: escapeMachine.reset }
  }
  args.layer(() =>
    btwSideKeymapLayer({
      open: (question) => args.openBtw(question),
      openPicker: () => args.openPicker(),
      close: () => args.controller.close(),
      escape: (event) => escapeMachine.key(event),
      canClose: () => args.controller.canCloseCurrentSide(),
    }),
  )
  return { layerRegistered: true, resetEscapeSequence: escapeMachine.reset }
}
