import type { V2RuntimeClock } from "./first-session-gate"

// Churn tracker (the round-7 quiet rule): two timestamps on the runtime
// clock that gate the first-session model release. markReplayStart records
// the start of the latest plugin config hook run on OpenCode 2 (the earliest
// observable signal of a host config replay; the registry events follow by
// 36 to 300 ms), and markRegistryEvent records the latest provider.updated
// or model.updated event. The model gate releases only after both signals
// have been quiet for 2000 ms; never observed counts as quiet. The gate's own
// admission probe (one register plus one dispose, each publishing a
// model.updated on the host) pauses the registry marks around its
// register-to-dispose span when the probe runs exempt; markReplayStart is
// never paused.

export type FirstSessionChurnTracker = {
  readonly markReplayStart: () => void
  readonly markRegistryEvent: () => void
  /** Suppress markRegistryEvent until the paired resume; nests by depth. */
  readonly pauseRegistryMarks: () => void
  /** Resume registry marking after a pause; two pauses need two resumes. */
  readonly resumeRegistryMarks: () => void
  /** The clock ms of the latest replay start; undefined before the first mark. */
  readonly lastReplayStartedAtMs: () => number | undefined
  /** The clock ms of the latest registry event; undefined before the first mark. */
  readonly lastRegistryEventAtMs: () => number | undefined
}

export function createFirstSessionChurnTracker(clock: V2RuntimeClock): FirstSessionChurnTracker {
  let lastReplayStartedAt: number | undefined
  let lastRegistryEventAt: number | undefined
  let pauseDepth = 0
  return {
    markReplayStart: () => {
      lastReplayStartedAt = clock.now()
    },
    markRegistryEvent: () => {
      if (pauseDepth > 0) return
      lastRegistryEventAt = clock.now()
    },
    pauseRegistryMarks: () => {
      pauseDepth += 1
    },
    resumeRegistryMarks: () => {
      pauseDepth = Math.max(0, pauseDepth - 1)
    },
    lastReplayStartedAtMs: () => lastReplayStartedAt,
    lastRegistryEventAtMs: () => lastRegistryEventAt,
  }
}

// The latest of the two signals, or undefined when neither was ever observed.
export function latestChurnSignalAtMs(churn: {
  readonly lastReplayStartedAtMs: () => number | undefined
  readonly lastRegistryEventAtMs: () => number | undefined
}): number | undefined {
  const replay = churn.lastReplayStartedAtMs()
  const event = churn.lastRegistryEventAtMs()
  if (replay === undefined) return event
  if (event === undefined) return replay
  return Math.max(replay, event)
}

// The config hook adapter's half of the replay mark: the plan source arms on
// every host-event debounce and consumes at the config hook entry, before any
// await, so the recorded timestamp is the run start.
export type ReplayStartMark = {
  readonly arm: () => void
  readonly consume: () => void
}

export function createReplayStartMark(mark: () => void): ReplayStartMark {
  let pending = false
  return {
    arm: () => {
      pending = true
    },
    consume: () => {
      if (!pending) return
      pending = false
      mark()
    },
  }
}
