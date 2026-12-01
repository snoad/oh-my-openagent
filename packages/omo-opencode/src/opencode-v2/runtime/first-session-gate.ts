// First-session settlement gate (the CI first-session race fix). The host
// releases its per-location activation hold the moment the plugin setup
// resolves, so a registration wipe that lands around setup resolution (the
// real host's async tool-registry init, CI run 14aa821f) can serve a
// location's first session without the plugin's tools, agents and system
// transform. The gate holds every prompt admission until the setup
// completed, then re-verifies the registration state inside a bounded churn
// window after setup; a detected loss restores through the plan source
// before the admission proceeds. Every wait is bounded and every bound
// failure is loud: a first session is never silently released into a
// plugin-less location.

export type V2RuntimeClock = {
  readonly now: () => number
  readonly setTimeout: (callback: () => void, ms: number) => () => void
}

export const realV2RuntimeClock: V2RuntimeClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms)
    return () => clearTimeout(handle)
  },
}

export type FirstSessionGateAdmission = {
  // Re-checks the registration state and restores a detected loss through
  // the plan source. Runs only inside the post-setup churn window.
  readonly verify: () => Promise<void>
}

export type FirstSessionGate = {
  /** Awaits setup completion, then verifies inside the churn window. */
  readonly admission: (input: FirstSessionGateAdmission) => Promise<void>
  /** Marks the boot complete and opens the post-setup churn window. */
  readonly setupComplete: () => void
  /** Rejects every waiting admission loudly with the boot failure. */
  readonly setupFailed: (error: unknown) => void
  /** Rejects every waiting admission loudly; the runtime is stopping. */
  readonly dispose: () => void
  /** True while the clock is inside the post-setup churn window. */
  readonly withinChurnWindow: () => boolean
  /** The clock ms at which setup completed; undefined before setupComplete. */
  readonly completedAtMs: () => number | undefined
}

type Waiter = {
  readonly resolve: () => void
  readonly reject: (error: Error) => void
  cancelTimer: () => void
}

export type FirstSessionGateOptions = {
  readonly clock: V2RuntimeClock
  /** Post-setup window in which admissions re-verify the registration state. */
  readonly churnWindowMs: number
  /** Bound on waiting for setup completion; exceeding it rejects loudly. */
  readonly holdBoundMs: number
}

export function createFirstSessionGate(options: FirstSessionGateOptions): FirstSessionGate {
  const clock = options.clock
  let finalAt: number | undefined
  let settled = false
  let failure: Error | undefined
  const waiters = new Set<Waiter>()

  const settle = (error?: Error): void => {
    if (settled) return
    settled = true
    failure = error
    for (const waiter of waiters) {
      waiter.cancelTimer()
      if (error === undefined) waiter.resolve()
      else waiter.reject(error)
    }
    waiters.clear()
  }

  const boundError = (detail: string): Error =>
    new Error(
      `[opencode-v2] first-session gate: ${detail}; rejecting the admission instead of serving it without the plugin`,
    )

  return {
    async admission(input) {
      if (!settled) {
        await new Promise<void>((resolve, reject) => {
          const waiter: Waiter = {
            resolve,
            reject,
            cancelTimer: () => undefined,
          }
          waiter.cancelTimer = clock.setTimeout(() => {
            waiters.delete(waiter)
            reject(boundError(`the location's plugin setup did not complete within ${String(options.holdBoundMs)}ms`))
          }, options.holdBoundMs)
          waiters.add(waiter)
        })
        if (failure !== undefined) throw failure
      }
      if (!this.withinChurnWindow()) return
      await input.verify()
    },
    setupComplete() {
      finalAt = clock.now() + options.churnWindowMs
      settle()
    },
    setupFailed(error) {
      const detail = error instanceof Error ? error.message : String(error)
      settle(boundError(`the plugin setup failed before the registrations settled: ${detail}`))
    },
    dispose() {
      settle(boundError("the runtime stopped while an admission was waiting for the plugin setup"))
    },
    withinChurnWindow: () => finalAt !== undefined && clock.now() < finalAt,
    completedAtMs: () => (finalAt === undefined ? undefined : finalAt - options.churnWindowMs),
  }
}
