import type { SnapshotStore } from "./snapshot-store"
import { translateSnapshotEvent } from "./snapshot-event-patches"
import { isSnapshotDiffV2Source } from "./v1-event-catalog"
import type { V1OutEvent, V1StatusOut, WritableV1SessionInfo } from "./v1-out-event"
import {
  createdOf,
  isRecord,
  payloadOf,
  stringField,
  type V2EventPayload,
  type V2IncomingEvent,
} from "./v2-event-payload"
import {
  mapV2SessionErrorToV1,
  retryStatusOf,
  sessionErrorKey,
  type V1SessionError,
} from "../orchestration/error-taxonomy"

// translate (plan task 14): maps one OpenCode 2 event onto the V1 events the
// engine consumes. Identity-first: session, message and part ids, tool
// names, statuses and error objects come from the event payload whenever it
// carries a field a V1 consumer reads; a payload that lacks them schedules a
// coalesced context() fetch through the snapshot store. Every translation
// needs the sessionID the payload carries; everything the catalog does not
// subscribe to is dropped with a debug log.
// Task 33: the synthesized session.error carries the V1 error name the V1
// fallback owners branch on (orchestration/error-taxonomy.ts), one execution
// synthesizes exactly one error (the host repeats the step failure on the
// execution event), and session.retry.scheduled becomes the V1 session.status
// retry the fallback owners read.

// The failure identity the store already synthesized, keyed by session. The
// store is per subscription loop, so the identity resets with it.
const synthesizedErrorKeys = new WeakMap<SnapshotStore, Map<string, string>>()

function errorKeysOf(snapshots: SnapshotStore): Map<string, string> {
  const existing = synthesizedErrorKeys.get(snapshots)
  if (existing !== undefined) return existing
  const created = new Map<string, string>()
  synthesizedErrorKeys.set(snapshots, created)
  return created
}

export function translate(v2Event: V2IncomingEvent, snapshots: SnapshotStore): V1OutEvent[] {
  const type = v2Event.type
  const payload = payloadOf(v2Event)
  if (payload === undefined) return drop(snapshots, type, "carries no payload")
  const sessionID = stringField(payload, "sessionID")
  if (sessionID === undefined) return drop(snapshots, type, "carries no sessionID")
  switch (type) {
    case "session.created":
      return sessionCreated(payload, sessionID, createdOf(v2Event) ?? 0, snapshots)
    case "session.renamed":
      return sessionRenamed(payload, sessionID, snapshots)
    case "session.deleted":
      snapshots.drop(sessionID)
      return [{ type: "session.deleted", properties: { sessionID, info: { id: sessionID } } }]
    case "session.status":
      return sessionStatus(payload, sessionID, snapshots)
    case "session.idle":
      return [{ type: "session.idle", properties: { sessionID } }]
    case "session.execution.failed":
      return sessionFailed("session.execution.failed", payload, sessionID, snapshots)
    case "session.step.failed":
      return sessionFailed("session.step.failed", payload, sessionID, snapshots)
    case "session.retry.scheduled":
      return retryScheduled(payload, sessionID, snapshots)
    case "session.step.started":
      // A new step means a new attempt: the previous failure identity no
      // longer suppresses anything.
      errorKeysOf(snapshots).delete(sessionID)
      return translateSnapshotEvent(type, payload, sessionID, createdOf(v2Event), snapshots)
    case "session.compaction.ended":
    case "session.compaction.failed":
      return [{ type, properties: { sessionID } }]
    default:
      if (!isSnapshotDiffV2Source(type)) return drop(snapshots, type, "is not a v1 catalog source")
      return translateSnapshotEvent(type, payload, sessionID, createdOf(v2Event), snapshots)
  }
}

function sessionFailed(
  source: string,
  payload: V2EventPayload,
  sessionID: string,
  snapshots: SnapshotStore,
): V1OutEvent[] {
  const mapped = mapV2SessionErrorToV1(payload.error)
  if (mapped === undefined) return drop(snapshots, source, "carries no provider error object")
  const key = sessionErrorKey(mapped)
  const keys = errorKeysOf(snapshots)
  const existing = keys.get(sessionID)
  if (key !== undefined && existing === key) {
    return drop(snapshots, source, "repeats the failure this execution already synthesized")
  }
  if (key !== undefined) keys.set(sessionID, key)
  return [{ type: "session.error", properties: { sessionID, error: mapped satisfies V1SessionError } }]
}

function retryScheduled(payload: V2EventPayload, sessionID: string, snapshots: SnapshotStore): V1OutEvent[] {
  const status = retryStatusOf(payload)
  if (status === undefined) return drop(snapshots, "session.retry.scheduled", "carries no retry attempt or error")
  void snapshots
  return [{ type: "session.status", properties: { sessionID, status: status satisfies V1StatusOut } }]
}

function sessionCreated(
  payload: V2EventPayload,
  sessionID: string,
  created: number,
  snapshots: SnapshotStore,
): V1OutEvent[] {
  const title = stringField(payload, "title")
  const slug = stringField(payload, "slug")
  const projectID = stringField(payload, "projectID")
  const version = stringField(payload, "version")
  const parentID = stringField(payload, "parentID")
  const directory = isRecord(payload.location) ? stringField(payload.location, "directory") : undefined
  const info: WritableV1SessionInfo = {
    id: sessionID,
    sessionID,
    ...(title === undefined ? {} : { title }),
    ...(slug === undefined ? {} : { slug }),
    ...(projectID === undefined ? {} : { projectID }),
    ...(version === undefined ? {} : { version }),
    ...(parentID === undefined ? {} : { parentID }),
    ...(directory === undefined ? {} : { directory }),
    time: { created },
  }
  snapshots.putSessionInfo(sessionID, info)
  return [{ type: "session.created", properties: { sessionID, info } }]
}

function sessionRenamed(payload: V2EventPayload, sessionID: string, snapshots: SnapshotStore): V1OutEvent[] {
  const title = stringField(payload, "title")
  if (title !== undefined) snapshots.renameSession(sessionID, title)
  snapshots.debug(`[v2-events] session.renamed merged the title of ${sessionID} into the session info registry`)
  return []
}

function sessionStatus(payload: V2EventPayload, sessionID: string, snapshots: SnapshotStore): V1OutEvent[] {
  const status = isRecord(payload.status) ? (payload.status as V1StatusOut) : undefined
  if (status === undefined) return drop(snapshots, "session.status", "carries no status")
  const events: V1OutEvent[] = [{ type: "session.status", properties: { sessionID, status } }]
  if (status.type === "idle") events.unshift({ type: "session.idle", properties: { sessionID } })
  return events
}

function drop(snapshots: SnapshotStore, type: string, reason: string): V1OutEvent[] {
  snapshots.debug(`[v2-events] dropped ${type}: ${reason}`)
  return []
}
