import { describe, expect, it } from "bun:test"

import {
  createToastQueue,
  DEFAULT_TOAST_DURATION_MS,
  TOAST_POST_TOAST_KEEP_MS,
  type ToastScheduler,
} from "./toast-queue"

// The toast queue behind omo.state (plan task 36 of the opencode-v2-compat
// plan). A manual scheduler drives time so expiry is proven at the exact
// duration-plus-grace boundary without any real timer.

type ManualTimer = { readonly at: number; callback: () => void; cancelled: boolean }

function createManualScheduler(start = 0): ToastScheduler & { readonly advance: (ms: number) => void } {
  let time = start
  const timers: ManualTimer[] = []
  return {
    now: () => time,
    setTimeout: (callback, ms) => {
      const timer: ManualTimer = { at: time + ms, callback, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    advance: (ms) => {
      time += ms
      for (const timer of [...timers]) {
        if (!timer.cancelled && timer.at <= time) {
          timer.cancelled = true
          timer.callback()
        }
      }
    },
  }
}

const toastBody = {
  message: "row toast",
  variant: "success",
  duration: 5_000,
} as const

describe("toast queue", () => {
  describe("#given a fresh queue", () => {
    it("enqueues exactly one toast per call with a unique id that every current() caller sees", () => {
      // given
      const scheduler = createManualScheduler()
      const queue = createToastQueue({ scheduler })

      // when
      queue.enqueue(toastBody)
      queue.enqueue({ ...toastBody, message: "second toast" })

      // then
      const firstRead = queue.current()
      const secondRead = queue.current()
      expect(firstRead.length).toBe(2)
      expect(secondRead.length).toBe(2)
      expect(new Set(firstRead.map((toast) => toast.id)).size).toBe(2)
      expect(secondRead.map((toast) => toast.id)).toEqual(firstRead.map((toast) => toast.id))
      expect(firstRead[0]?.message).toBe("row toast")
      queue.dispose()
    })

    it("expires a toast at duration plus the 60s keep window on the injected scheduler", () => {
      // given
      const scheduler = createManualScheduler(1_000)
      const queue = createToastQueue({ scheduler })
      queue.enqueue(toastBody)
      const expiryAt = 1_000 + 5_000 + TOAST_POST_TOAST_KEEP_MS

      // when
      scheduler.advance(expiryAt - 1_000 - 1)

      // then
      expect(queue.current().length).toBe(1)

      // when the grace window passes
      scheduler.advance(1)

      // then
      expect(queue.current().length).toBe(0)
      queue.dispose()
    })

    it("keeps serving an earlier-enqueued toast while a shorter-lived one is gone", () => {
      // given
      const scheduler = createManualScheduler()
      const queue = createToastQueue({ scheduler })
      queue.enqueue({ message: "short", variant: "info", duration: 1_000 })
      queue.enqueue({ message: "long", variant: "info", duration: DEFAULT_TOAST_DURATION_MS })

      // when the short toast's window passes but the long one's does not
      scheduler.advance(1_000 + TOAST_POST_TOAST_KEEP_MS)

      // then
      const remaining = queue.current()
      expect(remaining.map((toast) => toast.message)).toEqual(["long"])
      queue.dispose()
    })

    it("expires a toast without a duration at the default duration plus the keep window", () => {
      // given
      const scheduler = createManualScheduler()
      const queue = createToastQueue({ scheduler })
      queue.enqueue({ message: "no duration", variant: "warning" })

      // when
      scheduler.advance(DEFAULT_TOAST_DURATION_MS + TOAST_POST_TOAST_KEEP_MS - 1)

      // then
      expect(queue.current().length).toBe(1)

      // when
      scheduler.advance(1)

      // then
      expect(queue.current().length).toBe(0)
      queue.dispose()
    })

    it("stops serving and stops scheduling after dispose", () => {
      // given
      const scheduler = createManualScheduler()
      const queue = createToastQueue({ scheduler })
      queue.enqueue(toastBody)

      // when
      queue.dispose()
      scheduler.advance(DEFAULT_TOAST_DURATION_MS + TOAST_POST_TOAST_KEEP_MS + 1_000)

      // then
      expect(queue.current().length).toBe(0)
    })
  })
})
