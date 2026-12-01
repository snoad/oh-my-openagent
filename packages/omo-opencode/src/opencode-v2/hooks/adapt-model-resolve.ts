import { consumeSessionModelOverride } from "./model-override-store"
import { sessionHookTarget } from "./adapt-prompt-hook"
import { registryPackageLabel, registryPairLabel } from "../runtime/first-session-registry-observer"
import type { FirstSessionGate } from "../runtime/first-session-gate"
import type { FirstSessionModelGate } from "../runtime/first-session-model-gate"
import type { V2RuntimePluginContext } from "../runtime/start-v2-runtime"
import type { V2Runtime } from "../runtime/stop-v2-runtime"

// Model resolve adapter (plan task 16 of opencode-v2-compat). OpenCode 2
// runs the session "experimental.model.resolve" hook whenever the host
// resolves the model for a request; `model` is mutable but restricted to the
// same provider (the SDK keeps it a Model.Ref within one provider). The
// prompt adapter records model overrides requested by the V1 chat.message
// handler; this adapter applies them on the next resolution and drops
// cross-provider requests with one log line, attaching the evidence to the
// candidate LIM-3 entry in parity/v2-limits.ts.

export type V2ModelResolveEvent = {
  readonly sessionID: string
  readonly kind?: string
  readonly agent?: string
  readonly model: { id: string; providerID: string; variant?: string }
}

// Resolve-instant timeline line (round-6 instrumentation, log only): inside
// the first-session gate's churn window, one line per model resolution
// showing the host-selected model, the configured pair the model gate last
// read and the host's materialized default answer at the resolve instant.
// Read-only domain calls only; a failed read logs one line and the override
// application still runs.
async function logResolveLine(input: {
  readonly ctx: V2RuntimePluginContext
  readonly gate: FirstSessionGate | undefined
  readonly modelGate: FirstSessionModelGate | undefined
  readonly event: V2ModelResolveEvent
}): Promise<void> {
  if (input.gate === undefined || !input.gate.withinChurnWindow()) return
  const configured = input.modelGate?.lastConfiguredRead()
  const selected = { providerID: input.event.model.providerID, modelID: input.event.model.id }
  try {
    const models = (await input.ctx.model.list()).data
    const entry =
      configured === undefined
        ? undefined
        : models.find((model) => model.providerID === configured.providerID && model.modelID === configured.modelID)
    const served = (await input.ctx.model.default?.())?.data
    const servedOrDefault = served ?? undefined
    const selectedDiffers =
      configured !== undefined &&
      (selected.providerID !== configured.providerID || selected.modelID !== configured.modelID)
    const servedMatches =
      servedOrDefault !== undefined &&
      configured !== undefined &&
      servedOrDefault.providerID === configured.providerID &&
      servedOrDefault.modelID === configured.modelID
    console.warn(
      `[opencode-v2] model resolve: kind=${input.event.kind ?? "na"} agent=${input.event.agent ?? "na"} ` +
        `selected=${registryPairLabel(selected)} configured=${registryPairLabel(configured)} ` +
        `servedDefault=${registryPairLabel(served ?? undefined)} ` +
        `servedPackage=${registryPackageLabel(served?.package)} ` +
        `present=${entry === undefined ? "false" : "true"}`,
    )
    // The round-7 residual: the fallback picked another model while the
    // configured default was served with a package, so a host registry replay
    // overlapped the resolution. Loud, log only.
    if (
      selectedDiffers &&
      servedMatches &&
      registryPackageLabel(servedOrDefault?.package) !== "none" &&
      entry !== undefined
    ) {
      console.warn(
        `[opencode-v2] model resolve: the host selected ${registryPairLabel(selected)} ` +
          `while the configured default ${registryPairLabel(configured)} is served with a package; ` +
          `a host registry replay overlapped the resolution`,
      )
    }
  } catch (error) {
    console.warn(
      `[opencode-v2] model resolve: observation read failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

async function runModelResolve(event: V2ModelResolveEvent): Promise<void> {
  const override = consumeSessionModelOverride(event.sessionID)
  if (override === undefined) return
  if (override.providerID !== event.model.providerID) {
    console.warn(
      `[opencode-v2] dropped cross-provider model override ${override.providerID}/${override.modelID}: ` +
        `experimental.model.resolve stays within provider ${event.model.providerID} (LIM-3)`,
    )
    return
  }
  event.model.id = override.modelID
}

export async function registerModelResolveAdapter(input: {
  readonly ctx: V2RuntimePluginContext
  readonly runtime: V2Runtime
}): Promise<void> {
  const hookCtx = sessionHookTarget(input.ctx)
  await hookCtx.session.hook("experimental.model.resolve", (event: V2ModelResolveEvent) => {
    return logResolveLine({
      ctx: input.ctx,
      gate: input.runtime.firstSessionGate,
      modelGate: input.runtime.firstSessionModelGate,
      event,
    }).then(() => runModelResolve(event))
  })
}
