import { describe, expect, it } from "bun:test"

import { shouldRetryError } from "../../shared/model-error-classifier"
import { isAbortError } from "../../shared/is-abort-error"
import { parseAnthropicTokenLimitError } from "../../hooks/anthropic-context-window-limit-recovery/parser"
import {
  classifyRuntimeFallbackError,
  getRuntimeFallbackErrorName,
  getRuntimeFallbackStatusCode,
  isRuntimeFallbackRetryableError,
} from "@oh-my-opencode/model-core"
import { loadFixtureEvents } from "../parity/fake-v2-event-replay"
import { classifyV2SessionError, mapV2SessionErrorToV1 } from "./error-taxonomy"

// One hermetic test per recorded failure class (plan task 33): the exact
// error payload the host-2.4.1 fixtures recorded maps onto the V1 error name,
// and the real V1 readers branch the way the V1 handlers do on a V1 host.
// The retry_on_errors list is the runtime-fallback default.

const RETRY_ON_ERRORS = [429, 500, 502, 503, 504] as const

function recordedError(fixture: string): Record<string, unknown> {
  const events = loadFixtureEvents(fixture)
  const failed = events.find((event) => event.type === "session.execution.failed")
  if (failed === undefined) throw new Error(`fixture ${fixture} records no session.execution.failed`)
  const payload = failed.data as { error?: Record<string, unknown> }
  const error = payload.error
  if (error === undefined) throw new Error(`fixture ${fixture} carries no error object`)
  return error
}

describe("error-taxonomy recorded failure classes", () => {
  it("maps the recorded 401 class onto AuthenticationError and only the model-fallback branch retries it", () => {
    // given
    const recorded = recordedError("events-fail-401.jsonl")

    // when
    const mapped = mapV2SessionErrorToV1(recorded)
    const runtimeRetryable = isRuntimeFallbackRetryableError(mapped, RETRY_ON_ERRORS)
    const modelRetryable = shouldRetryError({
      name: mapped?.name,
      message: mapped?.message,
      statusCode: mapped?.statusCode,
    })

    // then
    expect(recorded.type).toBe("provider.auth")
    expect(recorded.status).toBe(401)
    expect(mapped?.name).toBe("AuthenticationError")
    expect(mapped?.statusCode).toBe(401)
    expect(getRuntimeFallbackErrorName(mapped)).toBe("AuthenticationError")
    expect(getRuntimeFallbackStatusCode(mapped)).toBe(401)
    expect(classifyRuntimeFallbackError(mapped)).toBeUndefined()
    expect(runtimeRetryable, "the runtime-fallback branch keeps 401 out of retry_on_errors").toBe(false)
    expect(modelRetryable, "the model-fallback chain advances on the V1 AuthenticationError name").toBe(true)
  })

  it("maps the recorded 429 class onto RateLimitError and both fallback branches retry it", () => {
    // given
    const recorded = recordedError("events-fail-429.jsonl")

    // when
    const mapped = mapV2SessionErrorToV1(recorded)
    const runtimeRetryable = isRuntimeFallbackRetryableError(mapped, RETRY_ON_ERRORS)
    const modelRetryable = shouldRetryError({
      name: mapped?.name,
      message: mapped?.message,
      statusCode: mapped?.statusCode,
    })

    // then
    expect(recorded.type).toBe("provider.rate-limit")
    expect(recorded.retryAfterMs).toBe(3000)
    expect(mapped?.name).toBe("RateLimitError")
    expect(mapped?.statusCode).toBe(429)
    expect(runtimeRetryable, "429 is in the runtime-fallback retry_on_errors").toBe(true)
    expect(modelRetryable).toBe(true)
  })

  it("maps the recorded model-not-found class onto ProviderModelNotFoundError and the runtime branch classifies it", () => {
    // given
    const recorded = recordedError("events-fail-404-model.jsonl")

    // when
    const mapped = mapV2SessionErrorToV1(recorded)
    const classified = classifyRuntimeFallbackError(mapped)
    const runtimeRetryable = isRuntimeFallbackRetryableError(mapped, RETRY_ON_ERRORS)
    const modelRetryable = shouldRetryError({
      name: mapped?.name,
      message: mapped?.message,
      statusCode: mapped?.statusCode,
    })

    // then
    expect(recorded.type).toBe("provider.invalid-request")
    expect(recorded.status).toBe(404)
    expect(mapped?.name).toBe("ProviderModelNotFoundError")
    expect(classified).toBe("model_not_found")
    expect(runtimeRetryable).toBe(true)
    expect(modelRetryable, "ProviderModelNotFoundError is a retryable V1 name").toBe(true)
  })

  it("maps the recorded context-overflow class onto ContextOverflowError and no fallback branch retries it", () => {
    // given
    const recorded = recordedError("events-fail-400-overflow.jsonl")

    // when
    const mapped = mapV2SessionErrorToV1(recorded)
    const classified = classifyRuntimeFallbackError(mapped)
    const runtimeRetryable = isRuntimeFallbackRetryableError(mapped, RETRY_ON_ERRORS)
    const modelRetryable = shouldRetryError({
      name: mapped?.name,
      message: mapped?.message,
      statusCode: mapped?.statusCode,
    })
    const parsed = parseAnthropicTokenLimitError(mapped)

    // then
    expect(recorded.type).toBe("provider.invalid-request")
    expect(recorded.status).toBe(400)
    expect(mapped?.name).toBe("ContextOverflowError")
    expect(classified).toBe("context_overflow")
    expect(runtimeRetryable, "the host owns overflow compaction; the fallback branch must not abort it").toBe(false)
    expect(modelRetryable).toBe(false)
    expect(parsed, "the anthropic recovery parser reads the mapped message").not.toBeNull()
    expect(parsed?.errorType).toBe("token_limit_exceeded_unknown")
  })

  it("maps the recorded transport-abort class onto ProviderConnectionError without becoming a user abort", () => {
    // given
    const recorded = recordedError("events-fail-abort.jsonl")

    // when
    const mapped = mapV2SessionErrorToV1(recorded)
    const runtimeRetryable = isRuntimeFallbackRetryableError(mapped, RETRY_ON_ERRORS)
    const modelRetryable = shouldRetryError({
      name: mapped?.name,
      message: mapped?.message,
      statusCode: mapped?.statusCode,
    })

    // then
    expect(recorded.type).toBe("provider.transport")
    expect(recorded.status).toBe(200)
    expect(mapped?.name).toBe("ProviderConnectionError")
    expect(isAbortError(mapped), "a host transport drop is not a user cancellation").toBe(false)
    expect(runtimeRetryable, "status 200 is outside the runtime-fallback retry codes").toBe(false)
    expect(modelRetryable, "ProviderConnectionError is a retryable V1 name").toBe(true)
  })

  it("classifies recorded payload shapes directly and falls unrecorded host errors to UnknownError with the status kept", () => {
    // given
    const recorded = recordedError("events-fail-500.jsonl")

    // when
    const classified = classifyV2SessionError(recorded)
    const unrecorded = mapV2SessionErrorToV1({
      type: "provider.auth",
      message: "provider refused",
      status: 403,
    })

    // then
    expect(classified?.id).toBeUndefined()
    expect(mapV2SessionErrorToV1(recorded)?.name).toBe("UnknownError")
    expect(mapV2SessionErrorToV1(recorded)?.statusCode).toBe(500)
    expect(isRuntimeFallbackRetryableError(mapV2SessionErrorToV1(recorded), RETRY_ON_ERRORS)).toBe(true)
    expect(unrecorded?.name).toBe("UnknownError")
    expect(unrecorded?.statusCode).toBe(403)
    expect(mapV2SessionErrorToV1({ type: "provider.auth", message: "no status" })).toEqual({
      name: "UnknownError",
      message: "no status",
      data: { v2: { type: "provider.auth", message: "no status" } },
    })
    expect(mapV2SessionErrorToV1("not an object")).toBeUndefined()
    expect(mapV2SessionErrorToV1(undefined)).toBeUndefined()
  })
})
