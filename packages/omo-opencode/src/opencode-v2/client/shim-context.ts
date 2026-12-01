import type {
  SessionCompactInput,
  SessionContextInput,
  SessionCreateInput,
  SessionGetInput,
  SessionInboxUser,
  SessionInterruptInput,
  SessionInterruptResponse,
  SessionListInput,
  SessionMessageInfo,
  SessionPromptInput,
  SessionInfo,
  SessionRemoveInput,
  SessionsResponse,
} from "@opencode/client"

// The OpenCode 2 ctx slices the V1 client shim consumes (task 12 of the
// opencode-v2-compat plan). Structural mirrors, not SDK type imports, for the
// agent/tool/provider entries: the pinned 2.4.1 SDK shapes are client-generated
// and unbranded, but the hermetic fake ctx (parity/fake-v2-context.ts) returns
// its own local mirrors for the editor-backed domains, so both the real ctx and
// the fake must satisfy this slice. Optional members (compact, remove) cover
// hosts whose SessionDomain omits them; the shim routes those calls to
// graceful paths instead of throwing.

export type V2ShimSessionDomain = {
  readonly create: (input?: SessionCreateInput) => Promise<SessionInfo>
  readonly get: (input: SessionGetInput) => Promise<SessionInfo>
  readonly list: (input?: SessionListInput) => Promise<SessionsResponse>
  readonly context: (input: SessionContextInput) => Promise<readonly SessionMessageInfo[]>
  readonly prompt: (input: SessionPromptInput) => Promise<SessionInboxUser>
  readonly interrupt: (input: SessionInterruptInput) => Promise<SessionInterruptResponse>
  readonly compact?: (input: SessionCompactInput) => Promise<unknown>
  readonly remove?: (input: SessionRemoveInput) => Promise<void>
}

export type V2ShimAgentInfo = {
  readonly id: string
  readonly name: string
  readonly mode: "subagent" | "primary" | "all"
  readonly description?: string
  readonly permissions?: ReadonlyArray<{
    readonly action: string
    readonly resource: string
    readonly effect: "allow" | "deny" | "ask"
  }>
}

export type V2ShimToolInfo = {
  readonly id: string
  readonly description?: string
}

export type V2ShimProviderInfo = {
  readonly id: string
  readonly name: string
  // The provider record's package (the pinned 2.4.1 Provider.Info carries it);
  // absent on editor-side entries that carry none.
  readonly package?: string
}

export type V2ShimMcpServer = {
  readonly name: string
  readonly status: unknown
}

export type V2ShimCommandInfo = {
  readonly name: string
  readonly description?: string
}

export type V2ShimModelInfo = {
  readonly id: string
  readonly modelID: string
  readonly providerID: string
  readonly name: string
  // The package the host materialization resolves onto the served model
  // (package: model.package ?? provider?.package, core/src/model.ts:212);
  // absent on editor-side model entries that carry no own package.
  readonly package?: string
  // The model entry's enabled flag (the pinned 2.4.1 Model.Info carries it);
  // absent when a ctx slice omits it.
  readonly enabled?: boolean
}

// The model editor read view the first-session model gate consumes (the
// pinned 2.4.1 ModelEditor narrowed to the configured-default lookup): the
// gate reads editor.default.get() through ctx.model.transform and asks the
// host's materialized served default through ctx.model.default().
export type V2ShimModelDefaultRef = { readonly providerID: string; readonly modelID: string }

export type V2ShimModelEditor = {
  readonly default: { readonly get: () => V2ShimModelDefaultRef | undefined }
}

// The pinned 2.4.1 promise registration (plugin/src/promise/registration.ts):
// transform resolves to { dispose } and the host keeps the callback captured,
// re-running it on every rebuild, until dispose removes it.
export type V2ShimModelTransformRegistration = {
  readonly dispose: () => Promise<void>
}

export type V2ShimContext = {
  // The pinned 2.4.1 Context carries location; the rpc toast sink registry
  // (plan task 36) keys on its directory. Optional: the session shim never reads it.
  readonly location?: { readonly directory: string }
  readonly session: V2ShimSessionDomain
  readonly agent: {
    readonly list: () => Promise<{ readonly data: ReadonlyArray<V2ShimAgentInfo> }>
  }
  readonly tool: {
    readonly list: () => Promise<ReadonlyArray<V2ShimToolInfo>>
  }
  readonly mcp: {
    readonly list: () => Promise<{ readonly data: ReadonlyArray<V2ShimMcpServer> }>
  }
  readonly command: {
    readonly list: () => Promise<{ readonly data: ReadonlyArray<V2ShimCommandInfo> }>
  }
  readonly provider: {
    readonly list: () => Promise<{ readonly data: ReadonlyArray<V2ShimProviderInfo> }>
  }
  readonly model: {
    readonly list: () => Promise<{ readonly data: ReadonlyArray<V2ShimModelInfo> }>
    readonly default?: () => Promise<{ readonly data: V2ShimModelInfo | null }>
    readonly transform: (callback: (editor: V2ShimModelEditor) => void) => Promise<V2ShimModelTransformRegistration>
  }
}
