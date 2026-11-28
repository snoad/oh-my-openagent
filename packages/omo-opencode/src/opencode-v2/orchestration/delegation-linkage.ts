import type { SessionCreateInput } from "@opencode/client"

import { updateSessionMetadata, type TodoStoreContext } from "../registration/todo-store"

// Delegation child linkage on OpenCode 2 (plan task 30). The V1 delegation
// creators (tools/delegate-task sync-session-creator, tools/call-omo-agent
// session-creator) send a create body whose typed fields are only parentID
// and title, plus tolerant extras carried through `as Record<string,
// unknown>`: model {providerID, modelID, variant?}, the question-denied
// permission rules and occasionally agent. The pinned 2.4.1 SessionCreateInput
// carries every one of those natively (parentID, agent, model, permissions),
// so the mapping below is a field rename, not a degradation; the plugin-owned
// omo.delegate bookkeeping rides the task-29 updateSessionMetadata mutex so
// the child stays identifiable across restarts. This is the glue with no V1
// home; the prompt-side routing (agents: [{ name }], generation params) is
// owned by the prompt codec and the task-17 context hook, never by this
// module.

const OMO_DELEGATE_METADATA_KEY = "omo.delegate"

// The tolerant V1 create body view (the typed V1 SessionCreateData body plus
// the extras the delegation creators pass through the Record cast).
export type V1DelegationCreateBody = {
  readonly parentID?: string
  readonly title?: string
  readonly agent?: unknown
  readonly model?: unknown
  readonly permission?: unknown
}

// The V1 SessionPermissionRule form QUESTION_DENIED_SESSION_PERMISSION uses.
type V1PermissionRuleView = {
  readonly permission?: unknown
  readonly action?: unknown
  readonly pattern?: unknown
}

export type DelegationCreateFields = {
  readonly agent?: string
  readonly model?: { readonly id: string; readonly providerID: string; readonly variant?: string }
  readonly permissions?: ReadonlyArray<{
    readonly action: string
    readonly resource: string
    readonly effect: "allow" | "deny" | "ask"
  }>
}

export type DelegationChildMetadata = {
  readonly parentID?: string
  readonly agent?: string
  readonly questionDenied?: boolean
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function permissionRulesOf(value: unknown): DelegationCreateFields["permissions"] {
  if (!Array.isArray(value)) return undefined
  const rules: Array<{
    readonly action: string
    readonly resource: string
    readonly effect: "allow" | "deny" | "ask"
  }> = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const rule = entry as V1PermissionRuleView
    const action = readString(rule.permission)
    const effect = rule.action === "deny" ? "deny" : rule.action === "allow" ? "allow" : undefined
    const resource = readString(rule.pattern)
    if (action === undefined || effect === undefined || resource === undefined) continue
    rules.push({ action, resource, effect })
  }
  return rules.length > 0 ? rules : undefined
}

// Maps the tolerant V1 create body extras onto the native SessionCreateInput
// fields. body.model carries the V1 {providerID, modelID, variant?} form (the
// session-creator rename to {id, providerID, variant} happens here); body.agent
// is the create-time targeting channel the pinned input exposes.
function delegationCreateFieldsOf(body: unknown): DelegationCreateFields {
  if (!isRecord(body)) return {}
  const record = body as V1DelegationCreateBody
  const agent = readString(record.agent)
  const agentFields = agent === undefined ? {} : { agent }
  if (!isRecord(record.model)) return agentFields
  const model = record.model as { providerID?: unknown; modelID?: unknown; id?: unknown; variant?: unknown }
  const providerID = readString(model.providerID)
  const modelID = readString(model.modelID) ?? readString(model.id)
  if (providerID === undefined || modelID === undefined) return agentFields
  const variant = readString(model.variant)
  return {
    ...agentFields,
    model: { id: modelID, providerID, ...(variant === undefined ? {} : { variant }) },
  }
}

function permissionFieldsOf(body: unknown): Pick<DelegationCreateFields, "permissions"> {
  if (!isRecord(body)) return {}
  const rules = permissionRulesOf((body as V1DelegationCreateBody).permission)
  return rules === undefined ? {} : { permissions: rules }
}

function questionDeniedOf(body: unknown): boolean {
  if (!isRecord(body)) return false
  const rules = permissionRulesOf((body as V1DelegationCreateBody).permission)
  return rules?.some((rule) => rule.action === "question" && rule.effect === "deny") ?? false
}

// Records the plugin-owned child bookkeeping under omo.delegate through the
// ONE sanctioned metadata write path whenever the create body carries the V1
// parent linkage (regular V1 creates never pass parentID). The patch merges,
// so other metadata keys survive.
export async function applyDelegationChildMetadata(
  ctx: TodoStoreContext,
  sessionID: string,
  body: unknown,
): Promise<void> {
  if (!isRecord(body)) return
  const record = body as V1DelegationCreateBody
  const parentID = readString(record.parentID)
  if (parentID === undefined) return
  const fields = delegationCreateFieldsOf(body)
  const metadata: DelegationChildMetadata = {
    parentID,
    ...(fields.agent === undefined ? {} : { agent: fields.agent }),
    ...(questionDeniedOf(body) ? { questionDenied: true } : {}),
  }
  await updateSessionMetadata(ctx, sessionID, { [OMO_DELEGATE_METADATA_KEY]: metadata })
}

// The full V2 SessionCreateInput projection of a V1 delegation create body:
// the typed fields the shim already carried plus the tolerant extras.
export function delegationSessionCreateInput(
  body: unknown,
  base: Pick<SessionCreateInput, "parentID" | "title" | "location">,
): SessionCreateInput {
  return {
    ...base,
    ...delegationCreateFieldsOf(body),
    ...permissionFieldsOf(body),
  }
}
