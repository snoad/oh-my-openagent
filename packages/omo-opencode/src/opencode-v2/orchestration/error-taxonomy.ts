// Error taxonomy (plan task 33): the OpenCode 2 host reports SessionError
// objects ({ type, message, status?, response?, retryAfterMs? }, pinned in
// @opencode/schema session-error.d.ts) on session.execution.failed and
// session.step.failed, while the V1 fallback owners branch on V1 error names
// (src/plugin/event.ts session.error handler feeding model-fallback, the
// runtime-fallback error-classifier and the anthropic context-window-limit
// recovery parser). This table maps every recorded host failure class onto
// the V1 name and status fields those readers consume, so the synthesized
// session.error event carries the identity the V1 handlers branch on.

export type V2SessionError = {
  readonly type: string
  readonly message: string
  readonly status?: number
  readonly response?: { readonly body?: string }
  readonly retryAfterMs?: number
}

// The V1-shaped error object: `name` is what extractErrorName and
// getRuntimeFallbackErrorName read, `statusCode` is what
// getRuntimeFallbackStatusCode and the model-fallback ErrorInfo read, and
// `message` stays the provider's own text (the retry-status key and the
// anthropic token-limit parser both match on it).
export type V1SessionError = {
  readonly name: string
  readonly message: string
  readonly statusCode?: number
  readonly data: { readonly v2: V2SessionError }
}

export type V2ErrorClass = {
  readonly id: string
  readonly v2Type: string
  readonly statusCode?: number
  readonly bodyCode?: string
  readonly v1ErrorName: string
}

// The five recorded failure classes of the host-2.4.1 fixtures
// (parity/fixtures/host-2.4.1/events-fail-*.jsonl), in match priority order.
// The default row covers every host failure the fixtures did not record: the
// status code stays on the mapped object so the status-driven V1 branches
// (runtime-fallback retry_on_errors) keep working for 5xx classes.
const V2_ERROR_CLASSES: readonly V2ErrorClass[] = [
  {
    id: "rate-limit-retry",
    v2Type: "provider.rate-limit",
    statusCode: 429,
    v1ErrorName: "RateLimitError",
  },
  {
    id: "auth-401",
    v2Type: "provider.auth",
    statusCode: 401,
    v1ErrorName: "AuthenticationError",
  },
  {
    id: "model-not-found",
    v2Type: "provider.invalid-request",
    bodyCode: "model_not_found",
    v1ErrorName: "ProviderModelNotFoundError",
  },
  {
    id: "context-overflow",
    v2Type: "provider.invalid-request",
    bodyCode: "context_length_exceeded",
    v1ErrorName: "ContextOverflowError",
  },
  {
    id: "transport-abort",
    v2Type: "provider.transport",
    v1ErrorName: "ProviderConnectionError",
  },
]

const DEFAULT_V1_ERROR_NAME = "UnknownError"

function bodyCodeOf(error: V2SessionError): string | undefined {
  const body = error.response?.body
  if (typeof body !== "string") return undefined
  const match = body.match(/"code"\s*:\s*"([^"]+)"/)
  return match?.[1]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readV2SessionError(value: unknown): V2SessionError | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.type !== "string" || typeof value.message !== "string") return undefined
  const response = isRecord(value.response) ? value.response : undefined
  const body = typeof response?.body === "string" ? response.body : undefined
  return {
    type: value.type,
    message: value.message,
    ...(typeof value.status === "number" ? { status: value.status } : {}),
    ...(body === undefined ? {} : { response: { body } }),
    ...(typeof value.retryAfterMs === "number" ? { retryAfterMs: value.retryAfterMs } : {}),
  }
}

export function classifyV2SessionError(error: V2SessionError): V2ErrorClass | undefined {
  const bodyCode = bodyCodeOf(error)
  return V2_ERROR_CLASSES.find(
    (candidate) =>
      candidate.v2Type === error.type &&
      (candidate.statusCode === undefined || candidate.statusCode === error.status) &&
      (candidate.bodyCode === undefined || candidate.bodyCode === bodyCode),
  )
}

// Maps one host SessionError onto the V1 error object. Returns undefined for
// anything that is not a structured SessionError (the translator drops those
// payloads, unchanged from task 14).
export function mapV2SessionErrorToV1(value: unknown): V1SessionError | undefined {
  const error = readV2SessionError(value)
  if (error === undefined) return undefined
  const classified = classifyV2SessionError(error)
  return {
    name: classified?.v1ErrorName ?? DEFAULT_V1_ERROR_NAME,
    message: error.message,
    ...(error.status === undefined ? {} : { statusCode: error.status }),
    data: { v2: error },
  }
}

// Identity of one failure execution: the host reports the same provider error
// on session.step.failed and again on session.execution.failed, and one
// execution must reach the V1 fallback owners exactly once. The translator
// suppresses an execution.failed whose error repeats the step failure it
// already synthesized; a new step or execution resets the identity.
export function sessionErrorKey(error: V1SessionError | undefined): string | undefined {
  if (error === undefined) return undefined
  return `${error.name}:${error.message}:${error.statusCode ?? ""}`
}

// V1 session.status retry shape (the @opencode-ai/sdk SessionStatus retry
// member) built from the session.retry.scheduled payload: the model-fallback
// retry-status handler and the runtime-fallback status handler consume the
// attempt and the provider message text. The host retry payload carries no
// model field, so the status keeps only what the host reported.
export type V1RetryStatus = {
  readonly type: "retry"
  readonly attempt: number
  readonly message: string
  readonly next: number
}

export function retryStatusOf(value: unknown): V1RetryStatus | undefined {
  if (!isRecord(value)) return undefined
  const attempt = typeof value.attempt === "number" ? value.attempt : undefined
  const error = readV2SessionError(value.error)
  if (attempt === undefined || error === undefined) return undefined
  const next = typeof value.at === "number" ? value.at : 0
  return { type: "retry", attempt, message: error.message, next }
}
