import { getBtwSideMetadata } from "../../features/btw-side/metadata"
import type { createBtwSideController } from "../../features/btw-side/tui-controller"
import { createBtwAdoptionCache } from "../../features/btw-side/tui-adoption-cache"
import { createBtwAdoptionGuard } from "../../features/btw-side/tui-adoption-guard"
import { createBtwParentValidator } from "../../features/btw-side/tui-parent-validator"
import type { BtwDataView } from "./btw-side-types"

// The adoption machinery of the V2 port (plan task 39), mirroring the V1
// tui-wiring.ts adoption flow: the metadata cache, the current-session guard
// and the parent validator are the reused pure V1 modules; the session read
// comes from the ctx.data cache. A refusal (the parent does not meet the V1
// validator rules) keeps the footer removed and is logged as one
// machine-consumable console.warn line with the V1 refusal reason.

type BtwSideController = ReturnType<typeof createBtwSideController>

const ADOPTION_REFUSAL_PREFIX = "[opencode-v2:btw-side] adoption refused"

function logAdoptionRefusal(payload: {
  readonly sessionID: string
  readonly parentSessionID?: string
  readonly reason: string
}): void {
  console.warn(`${ADOPTION_REFUSAL_PREFIX} ${JSON.stringify(payload)}`)
}

export type BtwSideAdoption = {
  readonly adoptSideSession: (sessionID: string) => Promise<void> | undefined
  readonly markDeleted: (sessionID: string) => void
  readonly reattaching: (sessionID: string) => boolean
  readonly failures: ReadonlySet<string>
  readonly dispose: () => void
}

export function createBtwSideAdoption(args: {
  readonly data: BtwDataView | undefined
  readonly controller: BtwSideController
  readonly currentSessionID: () => string | undefined
}): BtwSideAdoption {
  const guard = createBtwAdoptionGuard(args.currentSessionID)
  const cache = createBtwAdoptionCache()
  const validator = createBtwParentValidator({
    fetchStatus: async (sessionID) => (args.data?.session?.get(sessionID) !== undefined ? "exists" : "missing"),
  })
  const adoptionRequests = new Map<string, Promise<void>>()
  const reattachingSessions = new Set<string>()
  const adoptionFailures = new Set<string>()

  async function adoptValidatedMetadata(sessionID: string, parentSessionID: string): Promise<void> {
    if (!guard.canApply(sessionID, parentSessionID)) return
    const parentExists = await validator.exists(parentSessionID)
    if (!parentExists) {
      logAdoptionRefusal({ sessionID, parentSessionID, reason: "parent_missing" })
      return
    }
    if (!guard.canApply(sessionID, parentSessionID)) {
      logAdoptionRefusal({ sessionID, parentSessionID, reason: "guard_rejected" })
      return
    }
    args.controller.adopt(parentSessionID, sessionID)
  }

  function readAdoption(sessionID: string): Promise<void> | undefined {
    const pending = adoptionRequests.get(sessionID)
    if (pending) return pending
    const cached = cache.read(sessionID)
    if (cached.hydrated) {
      if (!cached.metadata) return undefined
      const request = adoptValidatedMetadata(sessionID, cached.metadata.parent_session_id).finally(() => {
        adoptionRequests.delete(sessionID)
      })
      adoptionRequests.set(sessionID, request)
      return request
    }
    reattachingSessions.add(sessionID)
    adoptionFailures.delete(sessionID)
    const request = (async (): Promise<void> => {
      try {
        const sessionView = args.data?.session?.get(sessionID)
        const metadata = getBtwSideMetadata(sessionView)
        if (!guard.canApply(sessionID)) return
        cache.write(sessionID, metadata)
        if (metadata === undefined) return
        await adoptValidatedMetadata(sessionID, metadata.parent_session_id)
      } catch (error) {
        if (guard.canApply(sessionID)) adoptionFailures.add(sessionID)
        logAdoptionRefusal({
          sessionID,
          reason: "lookup_failed",
          ...(error instanceof Error ? { detail: error.message } : {}),
        })
      } finally {
        reattachingSessions.delete(sessionID)
        adoptionRequests.delete(sessionID)
      }
    })()
    adoptionRequests.set(sessionID, request)
    return request
  }

  return {
    adoptSideSession: readAdoption,
    markDeleted: (sessionID) => {
      guard.markDeleted(sessionID)
      cache.removeForDeletion(sessionID)
      validator.markDeleted(sessionID)
    },
    reattaching: (sessionID) => reattachingSessions.has(sessionID),
    failures: adoptionFailures,
    dispose: () => guard.dispose(),
  }
}
