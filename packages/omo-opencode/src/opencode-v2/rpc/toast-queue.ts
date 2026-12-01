import type { OmoToastInput, OmoToastRecord } from "./contract"

// The server-side toast queue behind omo.state (plan task 36). Every toast is
// kept for its requested duration plus a 60s grace window so a polling TUI
// that shows each id once cannot miss one between polls; removal runs on the
// injected scheduler, never on a real timer in tests.

export type ToastScheduler = {
  readonly now: () => number
  readonly setTimeout: (callback: () => void, ms: number) => () => void
}

export const TOAST_POST_TOAST_KEEP_MS = 60_000

export const DEFAULT_TOAST_DURATION_MS = 5_000

export type ToastQueue = {
  readonly enqueue: (toast: OmoToastInput) => OmoToastRecord
  readonly current: () => readonly OmoToastRecord[]
  readonly dispose: () => void
}

type QueuedToast = {
  readonly record: OmoToastRecord
  readonly cancelTimer: () => void
}

export function createToastQueue(input: { readonly scheduler: ToastScheduler }): ToastQueue {
  const scheduler = input.scheduler
  const live = new Map<string, QueuedToast>()
  let nextId = 0

  return {
    enqueue(toast) {
      nextId += 1
      const record: OmoToastRecord = { ...toast, id: `omo-toast-${String(nextId).padStart(4, "0")}` }
      const keepMs = (toast.duration ?? DEFAULT_TOAST_DURATION_MS) + TOAST_POST_TOAST_KEEP_MS
      const cancelTimer = scheduler.setTimeout(() => {
        live.delete(record.id)
      }, keepMs)
      live.set(record.id, { record, cancelTimer })
      return record
    },
    current: () => [...live.values()].map((entry) => entry.record),
    dispose: () => {
      for (const entry of live.values()) entry.cancelTimer()
      live.clear()
    },
  }
}
