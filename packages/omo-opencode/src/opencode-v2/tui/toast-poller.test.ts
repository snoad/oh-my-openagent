import { describe, expect, it } from "bun:test"

import type { OmoStateOutput } from "../rpc/contract"
import { createToastDelivery } from "./toast-poller"

const neverTickScheduler = {
  setTimeout: (): (() => void) => () => {},
}

function emptyState(): OmoStateOutput {
  return {
    agents: { kind: "none" },
    config: { kind: "valid" },
    jobs: { kind: "none" },
    loop: { kind: "none" },
    toasts: [],
  }
}

function deliveryFor(
  readState: () => Promise<OmoStateOutput>,
  lines: string[],
): ReturnType<typeof createToastDelivery> {
  return createToastDelivery({
    context: {},
    readState,
    scheduler: neverTickScheduler,
    notify: (line) => lines.push(line),
  })
}

describe("toast poller failure log throttle", () => {
  it("#given three failed polls with the same message #when each delivers #then only the first failure of the streak logs", async () => {
    // given: the creation-time ready deliver completes before the scenario starts
    const lines: string[] = []
    const delivery = deliveryFor(async () => {
      throw new Error("omo state unavailable")
    }, lines)
    await delivery.ready

    // when
    await delivery.deliver()
    await delivery.deliver()
    await delivery.deliver()

    // then
    const failureLines = lines.filter((line) => line.startsWith("[opencode-v2:tui] state poll failed"))
    expect(failureLines).toHaveLength(1)
    expect(failureLines.at(0)).toContain("(1 in a row)")
    expect(failureLines.at(0)).toContain("omo state unavailable")
    expect(lines.filter((line) => line.startsWith("[opencode-v2:tui] state poll recovered"))).toHaveLength(0)
  })

  it("#given a failing streak that changes message then recovers #when a later failure arrives #then each change logs once, the recovery logs once and the next streak logs again", async () => {
    // given
    const lines: string[] = []
    let failure: { message: string } | undefined
    const delivery = deliveryFor(async () => {
      if (failure !== undefined) throw new Error(failure.message)
      return emptyState()
    }, lines)
    await delivery.ready

    // when: three identical failures, a different message, a success, then a fresh failure
    failure = { message: "gone" }
    await delivery.deliver()
    await delivery.deliver()
    await delivery.deliver()
    failure = { message: "moved" }
    await delivery.deliver()
    failure = undefined
    await delivery.deliver()
    failure = { message: "gone" }
    await delivery.deliver()

    // then
    const failureLines = lines.filter((line) => line.startsWith("[opencode-v2:tui] state poll failed"))
    expect(failureLines).toHaveLength(3)
    expect(failureLines.at(0)).toContain("(1 in a row)")
    expect(failureLines.at(0)).toContain("gone")
    expect(failureLines.at(1)).toContain("(4 in a row)")
    expect(failureLines.at(1)).toContain("moved")
    expect(failureLines.at(2)).toContain("(1 in a row)")
    const recoveryLines = lines.filter((line) => line.startsWith("[opencode-v2:tui] state poll recovered"))
    expect(recoveryLines).toHaveLength(1)
    expect(recoveryLines.at(0)).toContain("(4 in a row)")
    delivery.dispose()
  })
})
