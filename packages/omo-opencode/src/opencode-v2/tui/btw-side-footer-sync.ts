import { POLL_INTERVAL_MS } from "../../features/tui-sidebar/constants"
import { realTuiPollScheduler, type TuiPollScheduler } from "./toast-poller"

// The refresh loop of the btw-side prompt.footer label: the pinned host runs
// a slot claim's render body once per mount and untracked
// (packages/tui/src/plugin/render.tsx L86-92) and only remounts it on a
// session switch, when the keyed Show around the session route swaps the
// Prompt (packages/tui/src/app.tsx L1489). Within one session the label can
// therefore only move when the wiring re-registers the slot claim, which
// this module gates on a rendered signature (current session id plus the
// derived label, undefined included): an unchanged signature performs no
// re-registration, which is what closes the render -> onRender ->
// handleNavigation -> requestRender loop. The same check runs on a poll at
// the V1 sidebar interval so the parent status (read from the ctx.data
// session cache) stays fresh without any event.

export type BtwSideFooterSync = {
  readonly check: () => void
  readonly dispose: () => void
}

export function createBtwSideFooterSync(input: {
  readonly sessionID: () => string | undefined
  readonly label: (sessionID: string) => string | undefined
  readonly rerender: () => void
  readonly scheduler?: TuiPollScheduler
}): BtwSideFooterSync {
  const scheduler = input.scheduler ?? realTuiPollScheduler
  let disposed = false
  let cancelTimer: (() => void) | undefined
  let renderedSignature: string | undefined

  const signature = (): string => {
    const sessionID = input.sessionID()
    const label = sessionID === undefined ? undefined : input.label(sessionID)
    return JSON.stringify([sessionID ?? null, label ?? null])
  }

  const check = (): void => {
    if (disposed) return
    const signatureNow = signature()
    if (signatureNow === renderedSignature) return
    renderedSignature = signatureNow
    input.rerender()
  }

  const schedule = (): void => {
    if (disposed) return
    cancelTimer = scheduler.setTimeout(tick, POLL_INTERVAL_MS)
  }

  const tick = (): void => {
    if (disposed) return
    check()
    schedule()
  }

  renderedSignature = signature()
  schedule()

  return {
    check,
    dispose: () => {
      disposed = true
      cancelTimer?.()
    },
  }
}
