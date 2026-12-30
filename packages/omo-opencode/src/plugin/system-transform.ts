import type { DefaultModeConfig } from "../config/schema/default-mode"
import { reconcileSisyphusRuntimePrompt } from "../agents/sisyphus-runtime-prompt-reconciler"
import { reconcileNativeModelPrompts } from "../agents/native-model-prompt"
import type { NativePromptContext } from "../agents/native-prompt-frame"
import { log } from "../shared/logger"

const ULTRAWORK_MODE_TAG = "<ultrawork-mode>"

type UltraworkRestoration = {
  getSystemTransformGuidance?: (sessionID: string, modelID?: string) => string | undefined
}

/**
 * Collapse the opencode hook model record into the canonical
 * `"<providerID>/<id>"` string used throughout OMO (model ids arrive bare for
 * builtin providers). Ids that already carry a provider prefix pass through
 * unchanged so both hook payload shapes stay comparable.
 */
function toCanonicalModel(model: { id: string; providerID: string } | undefined): string | undefined {
  if (!model?.id) return undefined
  if (!model.providerID || model.id.startsWith(`${model.providerID}/`)) return model.id
  return `${model.providerID}/${model.id}`
}

/**
 * Run one system-transform step in isolation. The host turns a throwing
 * transform hook into a failed model request with no retry, so a step that
 * throws must degrade loudly instead of taking the request down. The zone's
 * system mutations are rolled back on failure so each step either completes
 * or leaves output.system exactly as it found it (same isolation contract as
 * runMessagesTransformHookSafely in messages-transform.ts).
 */
async function runSystemStepSafely(
  step: string,
  sessionID: string | undefined,
  system: string[],
  fn: () => void | Promise<void>,
): Promise<void> {
  const snapshot = [...system]
  try {
    await fn()
  } catch (error) {
    system.splice(0, system.length, ...snapshot)
    log("[system-transform] system transform step failed; kept prior system state", {
      step,
      sessionID,
      error: error instanceof Error ? error : new Error(String(error)),
    })
  }
}

export function createSystemTransformHandler(
  defaultMode?: DefaultModeConfig,
  getUltraworkMessage?: (agentName?: string, modelID?: string) => string,
  ultraworkRestoration?: UltraworkRestoration | null,
  getToolSnippets?: () => Record<string, string>,
  getSessionToolPermissions?: (sessionID?: string) => Promise<NativePromptContext["toolPermissions"]>,
): (
  input: { sessionID?: string; model: { id: string; providerID: string; [key: string]: unknown } },
  output: { system: string[] },
) => Promise<void> {
  return async (input, output): Promise<void> => {
    // The Sisyphus prompt body is model-specific and baked at registration
    // from the *configured* model in .omo/omo.jsonc. This per-request hook
    // is the only seam that knows the model actually selected at runtime, so
    // rebuild the whole body for the runtime model here (issue #5297/#6966).
    await runSystemStepSafely("reconcile-sisyphus-runtime-prompt", input.sessionID, output.system, () => {
      reconcileSisyphusRuntimePrompt(output.system, toCanonicalModel(input.model))
    })

    await runSystemStepSafely("reconcile-native-model-prompts", input.sessionID, output.system, async () => {
      const runtimePermissions = await getSessionToolPermissions?.(input.sessionID)
      const canRefreshTools = !getSessionToolPermissions || runtimePermissions !== undefined
      reconcileNativeModelPrompts(
        output.system,
        toCanonicalModel(input.model),
        canRefreshTools ? getToolSnippets?.() : undefined,
        undefined,
        runtimePermissions,
      )
    })

    await runSystemStepSafely("ultrawork-restoration-and-injection", input.sessionID, output.system, () => {
      const restoredGuidance = input.sessionID
        ? ultraworkRestoration?.getSystemTransformGuidance?.(input.sessionID, input.model?.id)
        : undefined
      if (restoredGuidance) {
        if (!output.system.some((part) => part.includes(ULTRAWORK_MODE_TAG))) {
          output.system.push(restoredGuidance)
        }
        return
      }

      if (!defaultMode?.ultrawork || !getUltraworkMessage) return

      // Avoid re-injecting if the ultrawork prompt is already in the system prompt
      // (e.g. after compaction the system prompt is rebuilt and this hook fires again)
      if (output.system.some((part) => part.includes(ULTRAWORK_MODE_TAG))) return

      const modelID = input.model?.id
      const ultraworkMessage = getUltraworkMessage("sisyphus", modelID)
      if (!ultraworkMessage) return

      output.system.push(ultraworkMessage)
    })
  }
}
