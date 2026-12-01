import type { OmoToastInput } from "./contract"

// The per-directory toast sink registry (plan task 36). The engine-side
// client shim resolves its sink by the ctx location directory, the same key
// the runtime uses for activeV2Runtimes; one runtime per directory owns one
// sink. The registry is a leaf module so the client side can import it
// without a cycle through the rpc server module.

export type V2ToastSink = {
  readonly enqueue: (toast: OmoToastInput) => void
}

const toastSinks = new Map<string, V2ToastSink>()

export function toastSinkFor(directory: string | undefined): V2ToastSink | undefined {
  if (directory === undefined) return undefined
  return toastSinks.get(directory)
}

export function setToastSink(directory: string, sink: V2ToastSink): void {
  toastSinks.set(directory, sink)
}

export function removeToastSink(directory: string): void {
  toastSinks.delete(directory)
}

export function resetOmoToastSinksForTesting(): void {
  toastSinks.clear()
}
