import { parseBtwQuestion } from "../../features/btw-side/btw-command-draft"
import { createBtwSideController } from "../../features/btw-side/tui-controller"
import type { BtwPromptRef } from "../../features/btw-side/tui-controller-types"
import { currentBtwSessionID, createBtwSideControllerDependencies, resolveBtwRpcClient } from "./btw-side-bridge"
import { createBtwSideAdoption } from "./btw-side-adoption"
import { btwFooterLabel, createBtwSideFooter, parentBtwStatusLabel } from "./btw-side-footer"
import { registerBtwSideKeymap } from "./btw-side-keymap"
import { logBtwSideRegistration } from "./btw-side-log"
import { openBtwPicker } from "./btw-side-picker"
import type { BtwDataView, BtwSideContextView } from "./btw-side-types"
import type { TuiModuleDeps } from "./module-list"
import type { TuiSetupContext } from "./tui-context-types"

// The V2 btw-side TUI wiring (plan task 39), replacing the V1
// features/btw-side/tui-wiring.ts: the reused V1 controller drives through
// the V2 bridge, the keymap layer replaces the raw stdin and
// _internalKeyInput interception (recorded under LIM-4), the prompt.footer
// slot carries the status label and doubles as the navigation signal, and
// session control runs through the omo-btw rpc channel while observation
// stays on ctx.data. The non-TUI engine (context-injector, metadata,
// server-session-registry) is untouched and runs in the server part.

export function registerBtwSideTui(context: TuiSetupContext, _deps: TuiModuleDeps): (() => void) | void {
  const view = context as TuiSetupContext & BtwSideContextView
  const { keymap, ui } = view
  const data: BtwDataView | undefined = view.data
  const rpcAvailable = resolveBtwRpcClient(view) !== undefined
  const canObserve = data?.session !== undefined
  if (!rpcAvailable && !canObserve) {
    logBtwSideRegistration({
      registered: false,
      reason: "omo-btw rpc client and data session cache unavailable",
    })
    return
  }

  const controller = createBtwSideController(createBtwSideControllerDependencies({ context: view }))
  const currentSessionID = (): string | undefined => currentBtwSessionID(view)
  const adoption = createBtwSideAdoption({ data, controller, currentSessionID })
  let pickerOpen = false

  const toast = (message: string): void => {
    ui?.toast?.show({ message, variant: "warning" })
  }

  const syntheticPromptRef = (text: string): BtwPromptRef => ({
    hasAttachments: false,
    input: text,
    set: () => undefined,
    submit: () => undefined,
  })

  async function deliverQuestion(sessionID: string, question: string): Promise<void> {
    if (question.length === 0) return
    const client = resolveBtwRpcClient(view)
    if (client === undefined) {
      toast("BTW started but the question could not be delivered.")
      return
    }
    try {
      await client.prompt({ sessionID, text: question })
    } catch {
      toast("BTW started but the question could not be delivered.")
    }
  }

  async function openBtw(question: string | undefined): Promise<void> {
    const sessionID = currentSessionID()
    if (sessionID !== undefined) await adoption.adoptSideSession(sessionID)
    if (currentSessionID() !== sessionID) return
    if (sessionID !== undefined && adoption.failures.has(sessionID)) {
      toast("Unable to verify whether this is a BTW conversation.")
      return
    }
    if (question !== undefined && question.trim().length > 0) {
      const draft = `/btw ${question.trim()}`
      const started = await controller.startFromPrompt(syntheticPromptRef(draft))
      if (!started) return
      const state = controller.state()
      if (state.phase === "open" && state.owned)
        await deliverQuestion(state.sideSessionID, parseBtwQuestion(draft).question)
      return
    }
    await openBtwPicker({
      data,
      ui,
      controller,
      currentSessionID,
      onDialogState: (open) => {
        pickerOpen = open
      },
    })
  }

  const isCurrentSideIdle = (): boolean => {
    const sessionID = currentSessionID()
    const sessionCache = data?.session
    if (sessionID === undefined || sessionCache === undefined) return false
    if (controller.side(sessionID) === undefined) return false
    if (sessionCache.status(sessionID) === "running") return false
    if ((sessionCache.permission.list(sessionID) ?? []).length > 0) return false
    return (sessionCache.form.list(sessionID) ?? []).length === 0
  }

  const keymapRegistration = registerBtwSideKeymap({
    layer: keymap === undefined ? undefined : (factory) => keymap.layer(factory),
    controller,
    isDialogOpen: () => pickerOpen,
    isCurrentSideIdle,
    openBtw: (question) => openBtw(question),
    openPicker: () =>
      openBtwPicker({
        data,
        ui,
        controller,
        currentSessionID,
        onDialogState: (open) => {
          pickerOpen = open
        },
      }),
  })

  const footer = createBtwSideFooter({
    ui: ui ?? {},
    trySolidImport: "renderer" in view,
    label: (sessionID) => {
      const state = controller.state()
      const parentSessionID =
        state.phase === "creating" || state.phase === "open" || state.phase === "closing"
          ? state.parentSessionID
          : controller.rootParent(sessionID)
      return btwFooterLabel({
        state,
        sessionID,
        sideNumber: controller.sideNumber(sessionID),
        parentStatus: parentBtwStatusLabel(data?.session, parentSessionID),
        reattaching: adoption.reattaching(sessionID),
      })
    },
    onRender: (sessionID) => {
      keymapRegistration.resetEscapeSequence()
      void (async () => {
        await controller.handleNavigation(sessionID)
        const state = controller.state()
        const related =
          state.phase === "creating"
            ? sessionID === state.parentSessionID
            : state.phase === "open" || state.phase === "closing"
              ? sessionID === state.parentSessionID || sessionID === state.sideSessionID
              : false
        if (related) return
        if (state.phase === "closing") await controller.waitUntilClosed()
        if (currentSessionID() === sessionID) await adoption.adoptSideSession(sessionID)
      })()
    },
  })

  const unsubscribeDeleted = data?.on("session.deleted", (event) => {
    const payload = event.data
    const sessionID = payload?.sessionID
    if (typeof sessionID !== "string") return
    adoption.markDeleted(sessionID)
    controller.handleSessionDeleted(sessionID)
  })

  if (!keymapRegistration.layerRegistered && !footer.claimRequested) {
    logBtwSideRegistration({
      registered: false,
      reason: "no keymap layer and no prompt.footer slot on the host context",
    })
  } else {
    logBtwSideRegistration({
      registered: true,
      slot: "prompt.footer",
      placement: "append",
      layer: keymapRegistration.layerRegistered,
    })
  }

  return () => {
    footer.unregister()
    unsubscribeDeleted?.()
    adoption.dispose()
    void controller.dispose()
  }
}
