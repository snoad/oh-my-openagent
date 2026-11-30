import type { V1MessageWithParts } from "./shape-codec-types"
import { toV1Messages } from "./to-v1-messages"
import type { V2ShimContext } from "./shim-context"

// Per-session message snapshot cache backing session.messages/message of the
// V2 client shim (plan task 12). The engine reads messages at ~64 call sites,
// so a read must not refetch while the cache is fresh; an admission (prompt or
// promptAsync) invalidates the touched session. The cached snapshot carries
// the session row stamps it was taken at: the V1 task tool's sync poller
// fetches messages on its first poll, which lands BEFORE the admitted
// execution finishes whenever the child runs slower than one poll interval
// (live-run attempt 2 run 1: the first fetch cached the pre-execution
// messages and the poller never saw the completed assistant, so the parent
// hung until the run bound killed it). A row whose stamps differ from the
// snapshot's is therefore treated as stale and refetched; identical stamps
// keep serving the cached pairs without touching the context endpoint.

export type SessionSnapshotStamps = {
  readonly busy?: number
  readonly idle?: number
  readonly updated?: number
}

export type CachedSnapshot = {
  readonly pairs: readonly V1MessageWithParts[]
  readonly stamps: SessionSnapshotStamps
}

export type SessionSnapshotCache = {
  readonly read: (sessionID: string) => CachedSnapshot | undefined
  readonly store: (sessionID: string, snapshot: CachedSnapshot) => void
  readonly invalidate: (sessionID: string) => void
}

export function createSessionSnapshotCache(): SessionSnapshotCache {
  const snapshots = new Map<string, CachedSnapshot>()
  return {
    read(sessionID) {
      return snapshots.get(sessionID)
    },
    store(sessionID, snapshot) {
      snapshots.set(sessionID, snapshot)
    },
    invalidate(sessionID) {
      snapshots.delete(sessionID)
    },
  }
}

function stampsOf(info: { time: { busy?: number; idle?: number; updated?: number } }): SessionSnapshotStamps {
  return { busy: info.time.busy, idle: info.time.idle, updated: info.time.updated }
}

function sameStamps(a: SessionSnapshotStamps, b: SessionSnapshotStamps): boolean {
  return a.busy === b.busy && a.idle === b.idle && a.updated === b.updated
}

// Cache-first read: identical row stamps serve the cached pairs without
// touching the context endpoint; missing or stale snapshots are fetched from
// ctx.session.context and stored with the row read BEFORE the fetch, so a
// completion landing between the two calls moves the stamps after the
// snapshot and forces the next read to refetch (reading the row after the
// fetch could pin pre-execution pairs under post-execution stamps).
export async function ensureSessionSnapshot(
  ctx: V2ShimContext,
  cache: SessionSnapshotCache,
  sessionID: string,
): Promise<readonly V1MessageWithParts[]> {
  const cached = cache.read(sessionID)
  if (cached !== undefined) {
    const row = await ctx.session.get({ sessionID })
    if (sameStamps(stampsOf(row), cached.stamps)) return cached.pairs
  }
  const stamps = stampsOf(await ctx.session.get({ sessionID }))
  const entries = await ctx.session.context({ sessionID })
  const pairs = toV1Messages({ sessionID, data: entries })
  cache.store(sessionID, { pairs, stamps })
  return pairs
}
