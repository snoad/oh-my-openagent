import type { BtwSideState } from "../../features/btw-side/tui-controller-types"
import type { BtwDataSessionCache, BtwFooterInput, BtwUiView } from "./btw-side-types"

// The prompt.footer slot contribution of the btw-side port (plan task 39),
// replacing the V1 session_prompt_right label slot. The pinned 2.4.1 slot
// tree (context.d.ts L136-182) exposes prompt.footer with
// { sessionID?, mode, showDetails }; the claim appends to it and renders the
// label the wiring derives from the controller state. The production text
// node is built through the @opentui/solid runtime resolved by dynamic await
// import inside the register path (the same pattern as src/tui.ts), and the
// hermetic tests inject a plain renderText factory. Each render doubles as
// the navigation signal: the pinned context has no route-change event, but
// the slot input re-renders reactively per session.

export function parentBtwStatusLabel(session: BtwDataSessionCache | undefined, parentSessionID: string): string {
  const permission = session?.permission.list(parentSessionID) ?? []
  if (permission.length > 0) return "main needs permission"
  const forms = session?.form.list(parentSessionID) ?? []
  if (forms.length > 0) return "main needs input"
  return session?.status(parentSessionID) === "running" ? "main working" : "main ready"
}

export function btwFooterLabel(input: {
  readonly state: BtwSideState
  readonly sessionID: string
  readonly sideNumber: number | undefined
  readonly parentStatus: string
  readonly reattaching: boolean
}): string | undefined {
  const { state, sessionID } = input
  if (state.phase === "creating" && sessionID === state.parentSessionID) return "BTW starting..."
  if (state.phase === "open" && sessionID === state.parentSessionID) return "BTW retained · ctrl+/ picker"
  if (state.phase === "open" && sessionID === state.sideSessionID) {
    const sideLabel = input.sideNumber === undefined ? "BTW side" : `BTW #${input.sideNumber}`
    return `${sideLabel} · ${input.parentStatus} · esc esc return · ctrl+/ picker · ctrl+c delete`
  }
  if (state.phase === "closing" && sessionID === state.sideSessionID) return "BTW closing..."
  if (state.phase === "closed" && input.reattaching) return "BTW from main · reattaching..."
  return undefined
}

function footerInputOf(input: unknown): BtwFooterInput | undefined {
  if (typeof input !== "object" || input === null) return undefined
  if (!("sessionID" in input) || !("mode" in input) || !("showDetails" in input)) return undefined
  const {
    sessionID,
    mode,
    showDetails,
  }: {
    readonly sessionID?: unknown
    readonly mode?: unknown
    readonly showDetails?: unknown
  } = input
  if (mode !== "normal" && mode !== "shell") return undefined
  if (typeof showDetails !== "boolean") return undefined
  return { ...(typeof sessionID === "string" ? { sessionID } : {}), mode, showDetails }
}

type SolidTextFactory = (label: string) => unknown

async function importSolidTextFactory(): Promise<SolidTextFactory | undefined> {
  try {
    const solid = await import("@opentui/solid")
    const { createElement, insert } = solid
    if (typeof createElement !== "function" || typeof insert !== "function") return undefined
    return (label) => {
      const text = createElement("text")
      insert(text, label)
      return text
    }
  } catch {
    return undefined
  }
}

export type BtwSideFooterRegistration = {
  readonly claimRequested: boolean
  readonly unregister: () => void
}

export function createBtwSideFooter(args: {
  readonly ui: BtwUiView
  readonly label: (sessionID: string) => string | undefined
  readonly onRender?: (sessionID: string) => void
  readonly renderText?: SolidTextFactory
  readonly trySolidImport?: boolean
}): BtwSideFooterRegistration {
  const slot = args.ui.slot
  if (slot === undefined) return { claimRequested: false, unregister: () => undefined }
  let renderText = args.renderText
  let cancelled = false
  let unregister: (() => void) | undefined

  const render = (rawInput: unknown): unknown => {
    const input = footerInputOf(rawInput)
    if (input === undefined) return undefined
    const sessionID = input.sessionID
    if (sessionID === undefined) return undefined
    args.onRender?.(sessionID)
    const label = args.label(sessionID)
    if (label === undefined) return undefined
    return renderText === undefined ? label : renderText(label)
  }

  // A host with a renderer resolves the text factory before the claim lands,
  // so production renders renderable text nodes only; factory-less contexts
  // (hermetic hosts) claim synchronously and expose the label string itself.
  if (renderText !== undefined || args.trySolidImport !== true) {
    unregister = slot({ append: "prompt.footer", render })
  } else {
    void importSolidTextFactory().then((factory) => {
      if (cancelled) return
      if (factory !== undefined) renderText = factory
      unregister = slot({ append: "prompt.footer", render })
    })
  }

  return {
    claimRequested: true,
    unregister: () => {
      cancelled = true
      unregister?.()
    },
  }
}
