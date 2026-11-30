import * as Plugin from "@opencode/plugin/promise/plugin"

import {
  startV2Runtime,
  V2AdapterPhaseError,
  V2EngineStartPhaseError,
  type V2RuntimeDeps,
  type V2RuntimePluginContext,
} from "./runtime/start-v2-runtime"
import { stopV2Runtime, type V2Runtime } from "./runtime/stop-v2-runtime"
import { parseHostVersion, type HostVersionInput } from "./version-guard"

type SetupContext = V2RuntimePluginContext & {
  readonly app?: HostVersionInput
}

// The host activates plugins per location and holds every request pipeline of
// that location until setup resolves (Plugin.Service.awaitActivation). When
// setup throws, the host records the failure without a log line, releases the
// hold, and serves the location's first sessions without the plugin's tools,
// agents and system transform (CI parity 46174036904 attempt 1). A transient
// boot failure must therefore stay inside the held window: retry here, where
// the host still waits, instead of letting the host open the gate on a failed
// activation. The final attempt rethrows so a genuinely broken boot still
// surfaces as a failed plugin instead of hanging the host forever.
const SETUP_RETRY_DELAYS_MS = [250, 750]

export async function startV2EngineWithRetry(
  context: V2RuntimePluginContext,
  deps: V2RuntimeDeps = {},
): Promise<V2Runtime> {
  let runtime: V2Runtime | undefined
  for (const retryDelayMs of SETUP_RETRY_DELAYS_MS) {
    try {
      runtime = await startV2Runtime(context, deps)
      break
    } catch (error) {
      // The bound: only an engine-start failure retries. It happens before
      // any ctx registration, and startV2Runtime already disposed whatever
      // the failed attempt acquired. An adapter-phase failure leaves ctx-side
      // registrations whose cleanup cannot be guaranteed, so it propagates.
      if (error instanceof V2AdapterPhaseError) throw error
      if (!(error instanceof V2EngineStartPhaseError)) throw error
      const cause = error.cause
      const detail = cause instanceof Error ? cause.message : String(cause)
      console.log(`[opencode-v2] engine start failed, retrying in ${String(retryDelayMs)}ms: ${detail}`)
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
    }
  }
  if (runtime === undefined) return startV2Runtime(context, deps)
  return runtime
}

// OpenCode 2 entry point. setup classifies the host version (task 8), then
// starts the real V1 engine through startV2Runtime: the task-12 client shim
// over this ctx, the D-9 dependency overrides and the refcounted process-wide
// state. Console output of the server process is what the host writes into
// the sandbox serve log, so the markers go through console. The returned
// cleanup stops the runtime. The V1 `server` export beside it keeps running
// the full plugin on OpenCode 1.x.
export const opencodeV2Server = Plugin.define({
  id: "oh-my-openagent",
  setup: async (context: SetupContext) => {
    const guard = parseHostVersion(context.app ?? {})
    if (!guard.ok) {
      console.log(`[opencode-v2] host unsupported ${guard.reason} ${guard.found}`)
      return undefined
    }
    console.log(`[opencode-v2] host supported ${guard.major}.${guard.minor}.${guard.patch}`)
    const runtime = await startV2EngineWithRetry(context)
    console.log("[opencode-v2] engine started")
    return () => stopV2Runtime(runtime)
  },
})
