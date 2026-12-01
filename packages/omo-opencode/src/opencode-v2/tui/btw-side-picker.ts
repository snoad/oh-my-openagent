import type { createBtwSideController } from "../../features/btw-side/tui-controller"
import type { BtwPromptRef } from "../../features/btw-side/tui-controller-types"
import { buildBtwPickerOptions, parseBtwPickerValue } from "../../features/btw-side/tui-picker-options"
import { classifyBtwSessionCatalog } from "../../features/btw-side/tui-session-catalog"
import type { BtwDataView, BtwUiView } from "./btw-side-types"

// The BTW picker of the V2 port (plan task 39), replacing the V1
// features/btw-side/tui-picker.ts: the pinned ui.dialog.select promise
// (context.d.ts L321-341) replaces the V1 DialogSelect replace/clear dance,
// and the catalog classifies the ctx.data session cache instead of the paged
// V1 HTTP listing. Option building and value parsing stay in the reused pure
// V1 modules.

type BtwSideController = ReturnType<typeof createBtwSideController>

function emptyPromptRef(): BtwPromptRef {
  return {
    hasAttachments: false,
    input: "",
    set: () => undefined,
    submit: () => undefined,
  }
}

export type BtwSidePickerArgs = {
  readonly data: BtwDataView | undefined
  readonly ui: BtwUiView | undefined
  readonly controller: BtwSideController
  readonly currentSessionID: () => string | undefined
  readonly onDialogState: (open: boolean) => void
}

export async function openBtwPicker(args: BtwSidePickerArgs): Promise<void> {
  const currentSessionID = args.currentSessionID()
  if (currentSessionID === undefined) {
    args.ui?.toast?.show({ variant: "warning", message: "BTW is unavailable before the session starts." })
    return
  }
  const sessions = args.data?.session?.list()
  if (sessions === undefined) {
    args.ui?.toast?.show({ variant: "error", message: "Unable to list BTW conversations." })
    return
  }
  const catalog = classifyBtwSessionCatalog(
    sessions.map((session) => ({ ...session, title: session.title ?? "" })),
    currentSessionID,
  )
  if (catalog === undefined) {
    args.ui?.toast?.show({ variant: "warning", message: "This BTW conversation no longer has a main session." })
    return
  }
  for (const [index, side] of catalog.sides.entries()) {
    args.controller.adopt(catalog.main.id, side.id, index + 1)
  }
  const picker = buildBtwPickerOptions(catalog, currentSessionID)

  async function refreshStaleSelection(sessionID: string): Promise<void> {
    args.ui?.toast?.show({
      variant: "warning",
      message: `BTW session ${sessionID} no longer exists. Refreshing the list.`,
    })
    await openBtwPicker(args)
  }

  args.onDialogState(true)
  let selected: string | undefined
  try {
    selected = await args.ui?.dialog?.select({
      title: "BTW conversations",
      placeholder: "Choose Main, a retained BTW, or New BTW",
      options: picker.options,
      current: picker.current,
    })
  } finally {
    args.onDialogState(false)
  }
  const selection = selected === undefined ? undefined : parseBtwPickerValue(selected)
  if (selection === undefined) return

  if (selection.type === "new") {
    await args.controller.startFromPrompt(emptyPromptRef(), selection.parentSessionID)
    return
  }

  const known = args.data?.session?.get(selection.sessionID) !== undefined
  if (!known) {
    await refreshStaleSelection(selection.sessionID)
    return
  }
  args.ui?.router?.navigate({ type: "session", sessionID: selection.sessionID })
}
