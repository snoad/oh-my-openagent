import { readSessionTodos, writeSessionTodos, type TodoStoreContext } from "../registration/todo-store"
import type { V2RuntimePluginContext } from "../runtime/start-v2-runtime"

// The compaction todo snapshot (plan task 32): the V1 compaction-todo
// preserver captures through the shim todo read but restores through the V1
// host module `opencode/session/todo`, which does not exist on OpenCode 2, so
// its restore is skipped there. This adapter-side snapshot closes the gap:
// session.compaction.started captures the plugin todo store and
// session.compaction.ended restores it through updateSessionMetadata when
// the current list is empty or a bootstrap placeholder, mirroring the V1
// shouldRestoreOverCurrentTodos semantics. The snapshot map is scoped to the
// registration closure, so a runtime stop drops it with the adapters.

type SnapshotTodo = Record<string, unknown>

const ATLAS_BOOTSTRAP_IDS = new Set(["orchestrate-plan", "pass-final-wave"])
const ATLAS_BOOTSTRAP_CONTENTS = new Set([
  "Complete ALL implementation tasks",
  "Pass Final Verification Wave - ALL reviewers APPROVE",
])

function isAtlasBootstrapTodo(todo: SnapshotTodo): boolean {
  return (
    (typeof todo["id"] === "string" && ATLAS_BOOTSTRAP_IDS.has(todo["id"])) ||
    (typeof todo["content"] === "string" && ATLAS_BOOTSTRAP_CONTENTS.has(todo["content"]))
  )
}

function hasDetailedTodos(todos: readonly SnapshotTodo[]): boolean {
  return todos.some((todo) => !isAtlasBootstrapTodo(todo))
}

function shouldRestoreOverCurrentTodos(args: {
  readonly snapshot: readonly SnapshotTodo[]
  readonly current: readonly SnapshotTodo[]
}): boolean {
  if (args.current.length === 0) return true
  const currentIsBootstrap = args.current.length > 0 && args.current.every(isAtlasBootstrapTodo)
  return currentIsBootstrap && hasDetailedTodos(args.snapshot)
}

export function createCompactionTodoSnapshot(ctx: V2RuntimePluginContext): {
  readonly capture: (sessionID: string) => Promise<void>
  readonly restore: (sessionID: string) => Promise<void>
} {
  const storeCtx = ctx as V2RuntimePluginContext & TodoStoreContext
  const snapshots = new Map<string, SnapshotTodo[]>()

  return {
    capture: async (sessionID) => {
      try {
        const todos = (await readSessionTodos(storeCtx, sessionID)) as unknown as SnapshotTodo[]
        if (todos.length === 0 || !hasDetailedTodos(todos)) {
          snapshots.delete(sessionID)
          return
        }
        snapshots.set(sessionID, todos)
      } catch (error) {
        console.warn("[opencode-v2] compaction todo snapshot capture skipped", { sessionID, error: String(error) })
        snapshots.delete(sessionID)
      }
    },
    restore: async (sessionID) => {
      const snapshot = snapshots.get(sessionID)
      if (snapshot === undefined || snapshot.length === 0) return
      try {
        const current = (await readSessionTodos(storeCtx, sessionID)) as unknown as SnapshotTodo[]
        if (!shouldRestoreOverCurrentTodos({ snapshot, current })) {
          snapshots.delete(sessionID)
          return
        }
        await writeSessionTodos(storeCtx, sessionID, snapshot)
      } catch (error) {
        console.warn("[opencode-v2] compaction todo snapshot restore skipped", { sessionID, error: String(error) })
        snapshots.delete(sessionID)
      } finally {
        snapshots.delete(sessionID)
      }
    },
  }
}
