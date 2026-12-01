import { describe, expect, test } from "bun:test"

import type { V2RuntimeClock } from "./first-session-gate"
import { createFirstSessionChurnTracker } from "./first-session-churn-tracker"

// Unit cases for the registry-mark pause the exempt probe leans on: the
// pause suppresses only markRegistryEvent, nests by depth, and the paired
// resume restores marking; markReplayStart records through a pause.

const clock: V2RuntimeClock = {
  now: () => 100,
  setTimeout: () => () => {},
}

describe("first-session churn tracker", () => {
  test("#given a paused tracker #when markRegistryEvent runs #then the registry timestamp stays undefined", () => {
    const tracker = createFirstSessionChurnTracker(clock)
    tracker.pauseRegistryMarks()
    tracker.markRegistryEvent()
    expect(tracker.lastRegistryEventAtMs(), "the paused mark is suppressed").toBeUndefined()
  })

  test("#given two pauses #when one resume runs #then marking stays suppressed and a second resume restores it", () => {
    const tracker = createFirstSessionChurnTracker(clock)
    tracker.pauseRegistryMarks()
    tracker.pauseRegistryMarks()
    tracker.markRegistryEvent()
    tracker.resumeRegistryMarks()
    tracker.markRegistryEvent()
    expect(tracker.lastRegistryEventAtMs(), "one resume leaves the deeper pause in force").toBeUndefined()
    tracker.resumeRegistryMarks()
    tracker.markRegistryEvent()
    expect(tracker.lastRegistryEventAtMs(), "the second resume restores marking").toBe(100)
  })

  test("#given a paused tracker #when markReplayStart runs #then the replay timestamp records", () => {
    const tracker = createFirstSessionChurnTracker(clock)
    tracker.pauseRegistryMarks()
    tracker.markReplayStart()
    expect(tracker.lastReplayStartedAtMs(), "the replay mark is unaffected by the pause").toBe(100)
  })

  test("#given a paused then resumed tracker #when markRegistryEvent runs #then the registry timestamp records again", () => {
    const tracker = createFirstSessionChurnTracker(clock)
    tracker.pauseRegistryMarks()
    tracker.markRegistryEvent()
    tracker.resumeRegistryMarks()
    tracker.markRegistryEvent()
    expect(tracker.lastRegistryEventAtMs(), "the resume restores marking").toBe(100)
  })
})
