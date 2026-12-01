import { POLL_INTERVAL_MS } from "../../features/tui-sidebar/constants"
import type { OmoStateOutput, OmoToastRecord } from "../rpc/contract"
import type { TuiSetupContext } from "./tui-context-types"

// The toast delivery half of the V2 TUI setup (plan task 37): one show-once
// memory fed by the omo.state poll and the rpc.omo.toast push, the poll kept
// on the V1 sidebar interval as the fallback. The scheduler is injected (no
// real timers in tests), the caller re-resolves the client at the moment of
// every read (it changes when the server restarts), a rejected state read
// keeps the last state for the next tick, and dispose stops the poll and
// clears the shown memory.

export type TuiPollScheduler = {
  readonly setTimeout: (callback: () => void | Promise<void>, ms: number) => () => void
}

export const realTuiPollScheduler: TuiPollScheduler = {
  setTimeout: (callback, ms) => {
    const handle = setTimeout(() => {
      void callback()
    }, ms)
    return () => {
      clearTimeout(handle)
    }
  },
}

export const OMO_TOAST_FALLBACK_TITLE = "Oh My OpenAgent"

export type ToastDelivery = {
  readonly show: (toast: OmoToastRecord) => void
  readonly deliver: () => Promise<void>
  readonly ready: Promise<void>
  readonly dispose: () => void
}

export type ToastDeliveryInput = {
  readonly context: TuiSetupContext
  readonly readState: () => Promise<OmoStateOutput>
  readonly scheduler: TuiPollScheduler
  readonly notify: (line: string) => void
}

export function createToastDelivery(input: ToastDeliveryInput): ToastDelivery {
  const shown = new Set<string>()
  let disposed = false
  let delivering = false
  let cancelTimer: (() => void) | undefined
  let failuresInARow = 0

  const show = (toast: OmoToastRecord): void => {
    if (shown.has(toast.id)) return
    shown.add(toast.id)
    input.context.ui?.toast?.show({
      title: toast.title ?? OMO_TOAST_FALLBACK_TITLE,
      message: toast.message,
      variant: toast.variant,
      duration: toast.duration,
    })
  }

  const deliver = async (): Promise<void> => {
    if (disposed || delivering) return
    delivering = true
    try {
      const state = await input.readState()
      failuresInARow = 0
      for (const toast of state.toasts) show(toast)
    } catch (error) {
      // The queue keeps its last known state; the next poll or push retries.
      failuresInARow += 1
      input.notify(
        `[opencode-v2:tui] state poll failed (${String(failuresInARow)} in a row): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    } finally {
      delivering = false
    }
  }

  const tick = async (): Promise<void> => {
    if (disposed) return
    await deliver()
    schedule()
  }

  const schedule = (): void => {
    if (disposed) return
    cancelTimer = input.scheduler.setTimeout(tick, POLL_INTERVAL_MS)
  }

  const ready = tick()

  return {
    show,
    deliver,
    ready,
    dispose: () => {
      disposed = true
      cancelTimer?.()
      shown.clear()
    },
  }
}
