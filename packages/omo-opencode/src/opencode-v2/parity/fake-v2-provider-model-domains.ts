// Provider and model editor domains for the fake OpenCode 2 plugin context, task 9 of the opencode-v2-compat
// plan. Local structural mirrors of the pinned node_modules/@opencode/plugin 2.4.1 declarations: the provider
// editor owns the provider records (with their model maps), the model editor owns model overrides and the
// default selection, and its provider view reads the same records before model transforms (ModelEditor.provider).

import {
  registerEditorTransform,
  type FakeEditorDomainResult,
  type FakeListEnvelope,
  type FakeLocationRef,
} from "./fake-v2-editors"
import { createModelEditor, type FakeModelDomain, type FakeModelEditor } from "./fake-v2-model-domain"
import type { FakeHookRegistry, FakeRegistration } from "./fake-v2-registry"
import type { RegisteredModelInfo, RegisteredProviderInfo } from "../registration/provider-model"

// Provider editor domain for the fake OpenCode 2 plugin context, task 9 of
// the opencode-v2-compat plan. The fake carries the REAL pinned registration
// item types (MutableProviderInfo / MutableModelInfo over @opencode/plugin
// 2.4.1): a fake whose item types make every field optional proves nothing
// about entry completeness, which is how the missing Model.Info time field
// slipped through to the host (task 28 repair).

export type FakeProviderInfo = RegisteredProviderInfo

export type FakeModelInfo = RegisteredModelInfo

export type FakeProviderRecord = {
  provider: FakeProviderInfo
  models: ReadonlyMap<string, FakeModelInfo>
  sourceConnection?: Record<string, unknown>
}

export type FakeProviderEditor = {
  list(): FakeProviderRecord[]
  get(providerID: string): FakeProviderRecord | undefined
  add(record: {
    info: FakeProviderInfo
    models: ReadonlyArray<FakeModelInfo>
    sourceConnection?: Record<string, unknown>
  }): void
  update(providerID: string, update: (provider: FakeProviderInfo) => void): void
  remove(providerID: string): void
  readonly models: {
    set(providerID: string, models: ReadonlyArray<FakeModelInfo>): void
    update(providerID: string, modelID: string, update: (model: FakeModelInfo) => void): void
    remove(providerID: string, modelID: string): void
  }
}

export interface FakeProviderDomain {
  list(input?: { readonly location?: { readonly directory?: string } }): Promise<FakeListEnvelope<FakeProviderInfo>>
  get(input: { readonly providerID: string }): Promise<FakeProviderInfo>
  transform(callback: (editor: FakeProviderEditor) => void): Promise<FakeRegistration>
  reload(): Promise<void>
}

export type { FakeModelEditor, FakeModelDomain } from "./fake-v2-model-domain"

// Store twin of FakeProviderRecord: mutable model map the editor writes through; the public mirror stays ReadonlyMap.
type ProviderStoreRecord = {
  provider: FakeProviderInfo
  models: Map<string, FakeModelInfo>
  sourceConnection?: Record<string, unknown>
}

export type ProviderStores = {
  readonly records: Map<string, ProviderStoreRecord>
  readonly models: FakeModelInfo[]
  defaultModel: { providerID: string; modelID: string } | undefined
}

function createProviderStores(): ProviderStores {
  return { records: new Map(), models: [], defaultModel: undefined }
}

// The host's supportsText (core/src/model.ts:352 at v2.4.1): a model counts
// as a text model when neither capability list excludes text.
function supportsText(model: Pick<FakeModelInfo, "capabilities">): boolean {
  const textOf = (items: readonly string[]): boolean =>
    items.length === 0 || items.some((item) => item.startsWith("text"))
  return textOf(model.capabilities.input) && textOf(model.capabilities.output)
}

// hasPackage (core/src/model-resolver.ts:473): Boolean(model.package).
function isPackagedValue(packageValue: string | undefined): boolean {
  return typeof packageValue === "string" && packageValue.length > 0
}

// The fake's stand-in for the host's materialized available list: the
// enabled packaged text-capable models (hasPackage + supportsText,
// core/src/model-resolver.ts:552-556), records first, then overrides.
function firstAvailableTextModel(stores: ProviderStores): FakeModelInfo | undefined {
  const fromRecords = [...stores.records.values()].flatMap((record) => [...record.models.values()])
  return [...fromRecords, ...stores.models].find(
    (model) =>
      model.enabled === true &&
      supportsText(model) &&
      isPackagedValue(model.package ?? stores.records.get(model.providerID)?.provider.package),
  )
}

function createProviderEditor(stores: ProviderStores): FakeProviderEditor {
  return {
    list: () => [...stores.records.values()],
    get: (providerID: string) => stores.records.get(providerID),
    add: (record) => {
      stores.records.set(record.info.id, {
        provider: record.info,
        models: new Map(record.models.map((model) => [model.id, model])),
        sourceConnection: record.sourceConnection,
      })
    },
    update: (providerID, update) => {
      const record = stores.records.get(providerID)
      if (record) update(record.provider)
    },
    remove: (providerID) => {
      stores.records.delete(providerID)
    },
    models: {
      set: (providerID, models) => {
        const record = stores.records.get(providerID)
        if (record) record.models = new Map(models.map((model) => [model.id, model]))
      },
      update: (providerID, modelID, update) => {
        const model = stores.records.get(providerID)?.models.get(modelID)
        if (model) update(model)
      },
      remove: (providerID, modelID) => {
        stores.records.get(providerID)?.models.delete(modelID)
      },
    },
  }
}

export function createProviderModelDomains(input: {
  readonly registry: FakeHookRegistry
  readonly directory: string
}): {
  readonly provider: FakeEditorDomainResult<FakeProviderDomain, FakeProviderEditor>
  readonly model: FakeEditorDomainResult<FakeModelDomain, FakeModelEditor>
} {
  const live = createProviderStores()
  const providerDomain: FakeProviderDomain = {
    async list() {
      return {
        location: { directory: input.directory },
        data: [...live.records.values()].map((record) => record.provider),
      }
    },
    async get(getInput) {
      const record = live.records.get(getInput.providerID)
      if (!record) throw new Error(`fake v2: unknown provider ${getInput.providerID}`)
      return record.provider
    },
    transform: (callback) => registerEditorTransform(input.registry, "provider", createProviderEditor(live), callback),
    async reload() {},
  }
  const modelDomain: FakeModelDomain = {
    async list() {
      // Pinned 2.4.1 contract: the domain list answers every materialized candidate, records first then overrides.
      const fromRecords = [...live.records.values()].flatMap((record) => [...record.models.values()])
      return { location: { directory: input.directory }, data: [...fromRecords, ...live.models] }
    },
    async default() {
      // The materialized serve rule the runner's first fallback branch
      // evaluates: the configured default only when enabled AND packaged
      // (its own package or the provider record's, core/src/model.ts:212),
      // otherwise the first packaged text model. The fake's immediate
      // materialization cannot model the editor-leads race.
      const editor = createModelEditor(live)
      const selection = live.defaultModel
      const configured = selection ? editor.get(selection.providerID, selection.modelID) : undefined
      const served =
        configured !== undefined &&
        configured.enabled === true &&
        isPackagedValue(configured.package ?? live.records.get(configured.providerID)?.provider.package)
          ? configured
          : firstAvailableTextModel(live)
      if (served === undefined) return { location: { directory: input.directory }, data: null }
      const materialized: FakeModelInfo = {
        ...served,
        package: served.package ?? live.records.get(served.providerID)?.provider.package,
      }
      return { location: { directory: input.directory }, data: materialized }
    },
    transform: (callback) => registerEditorTransform(input.registry, "model", createModelEditor(live), callback),
    async reload() {},
  }
  return {
    provider: {
      domain: providerDomain,
      freshEditor: () => createProviderEditor(createProviderStores()),
    },
    model: {
      domain: modelDomain,
      freshEditor: () => createModelEditor(createProviderStores()),
    },
  }
}
