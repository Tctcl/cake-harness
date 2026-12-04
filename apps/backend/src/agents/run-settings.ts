import { AppError } from '../errors.js'
import type { GlobalModel } from '../providers/model-list.js'
import type { AgentProfile, ThinkingLevel } from './agent-repository.js'
import { THINKING_LEVELS } from './agent-repository.js'

/**
 * The model every run falls back to: cheap, fast and reasoning, on the account every install starts with. A key of the
 * merged list (`vendor:slug`), because a model — not a key — decides who pays for it.
 */
export const DEFAULT_MODEL_KEY = 'deepseek:deepseek-v4.1-flash'

/**
 * The provider id the merged list answers on. A request for this pair is the router's; a real provider can never collide
 * with it, because an account's own id is `<provider>~<account id>`.
 */
export const ROUTER_PROVIDER = 'router'

const KEY_SEPARATOR = '~'

/**
 * The model-runtime provider id of one connected account: `<provider>~<account id>`. Each account is registered as its own
 * provider, so the message a call commits names the account that served it.
 */
export const providerIdFor = (provider: string, accountId: string): string => `${provider}${KEY_SEPARATOR}${accountId}`

/** The account a model-runtime provider id names, or `undefined` for a bare provider id. */
export const accountIdOf = (providerId: string): string | undefined => {
  const at = providerId.indexOf(KEY_SEPARATOR)

  return at <= 0 ? undefined : providerId.slice(at + 1)
}

/** One row of the merged list, as validation reads it. */
export interface ModelChoice {
  readonly key: string
  readonly name: string
  readonly active: boolean
  /** How many accounts offer it. Zero is a model whose every account was removed, which cannot run. */
  readonly accountCount: number
}

/** What a saved setting is checked against: the one merged list and nothing per workspace. */
export interface ModelCatalog {
  readonly models: ReadonlyMap<string, ModelChoice>
}

/** The catalog a request is validated against, built from the same list the pickers read. */
export const modelCatalogOf = (models: readonly GlobalModel[]): ModelCatalog => ({
  models: new Map(
    models.map((model) => [
      model.key,
      { key: model.key, name: model.name, active: model.active, accountCount: model.offerings.length },
    ]),
  ),
})

/** The model a run uses: the router answers it, and its id is the key of the merged list. */
export interface RunSettings {
  readonly model: { readonly provider: string; readonly modelId: string }
  readonly thinkingLevel: ThinkingLevel
}

/** One conversation's departures from its agent. Null keeps the agent's setting. */
export interface RunSettingsOverrides {
  readonly credentialId: string | null
  readonly modelId: string | null
  readonly thinkingLevel: ThinkingLevel | null
}

export type RunSettingsPatch = Partial<RunSettingsOverrides>

/** One field of a conversation's overrides, as a caller names the field it must drop. */
export type RunSettingsOverrideKey = keyof RunSettingsOverrides

/** Overlay a conversation's settings without ever writing them back to the agent profile. */
export const mergeRunSettings = (agent: AgentProfile, overrides: RunSettingsPatch = {}): AgentProfile => ({
  ...agent,
  credentialId: overrides.credentialId ?? agent.credentialId,
  modelId: overrides.modelId ?? agent.modelId,
  thinkingLevel: overrides.thinkingLevel ?? agent.thinkingLevel,
})

/**
 * Whether a model can run, and why not when it cannot. `selection` is the difference between saving a setting and running
 * one: a deactivated model cannot be picked afresh, but a conversation that already names it keeps working — deactivating a
 * model mid-week must not brick a running thread.
 */
export const checkModel = (catalog: ModelCatalog, modelKey: string, selection: boolean): ModelChoice => {
  const model = catalog.models.get(modelKey)
  if (model === undefined) {
    throw new AppError(`Cake does not know the model “${modelKey}”.`, {
      statusCode: 400,
      code: 'MODEL_UNKNOWN',
    })
  }
  if (selection && !model.active) {
    throw new AppError(`“${model.name}” is deactivated in Settings → Providers → Models.`, {
      statusCode: 400,
      code: 'MODEL_DEACTIVATED',
    })
  }
  if (model.accountCount === 0) {
    throw new AppError(`No connected account offers “${model.name}” any more. Add one in Settings → Providers.`, {
      statusCode: 400,
      code: 'MODEL_NO_ACCOUNT',
    })
  }

  return model
}

/**
 * Refuses settings an agent could never run with, at the moment they are saved rather than at the first message: a model
 * Cake does not know, one the user deactivated, or one whose every account was removed.
 */
export const validateRunSettings = (
  settings: { readonly credentialId?: string | null | undefined; readonly modelId?: string | null | undefined },
  catalog: ModelCatalog,
): void => {
  const { modelId } = settings
  if (modelId === undefined || modelId === null) return

  checkModel(catalog, modelId, true)
}

const modelRunnable = (catalog: ModelCatalog, modelKey: string): boolean => {
  const model = catalog.models.get(modelKey)

  return model !== undefined && model.accountCount > 0
}

/**
 * Which of a conversation's overrides the install no longer honours: a model the catalog stopped serving, or one no account
 * offers any more. A deactivated model stays: the person chose it, and the row says the model is off for new selections.
 */
export const unusableOverrides = (
  overrides: RunSettingsOverrides,
  catalog: ModelCatalog,
): RunSettingsOverrideKey[] => {
  const unusable: RunSettingsOverrideKey[] = []
  if (overrides.modelId !== null && !modelRunnable(catalog, overrides.modelId)) unusable.push('modelId')
  if (overrides.thinkingLevel !== null && !THINKING_LEVELS.includes(overrides.thinkingLevel)) {
    unusable.push('thinkingLevel')
  }

  return unusable
}

/** Validate a sub agent's complete model ceiling and its default before the profile is written. */
export const validateSubagentRunSettings = (
  settings: {
    readonly credentialId: string | null
    readonly modelId: string
    readonly allowedModels: readonly string[]
  },
  catalog: ModelCatalog,
): void => {
  if (settings.allowedModels.length === 0 || new Set(settings.allowedModels).size !== settings.allowedModels.length) {
    throw new AppError('allowedModels must contain each model at most once', {
      statusCode: 400,
      code: 'SUBAGENT_MODELS_INVALID',
    })
  }
  if (!settings.allowedModels.includes(settings.modelId)) {
    throw new AppError('the default model must be in allowedModels', {
      statusCode: 400,
      code: 'SUBAGENT_DEFAULT_MODEL_NOT_ALLOWED',
    })
  }
  for (const modelId of settings.allowedModels) validateRunSettings({ modelId }, catalog)
}

/**
 * What a run uses: the agent's own model, else the install's default, resolved to the router. Refuses with a message that
 * says what to do, because the alternative is a run that fails somewhere nobody looks. A deactivated model is *not* refused
 * here — a conversation already running on it keeps running.
 */
export const resolveRunSettings = (agent: AgentProfile, catalog: ModelCatalog): RunSettings => {
  const modelKey = agent.modelId ?? DEFAULT_MODEL_KEY
  checkModel(catalog, modelKey, false)

  return {
    model: { provider: ROUTER_PROVIDER, modelId: modelKey },
    thinkingLevel: agent.thinkingLevel,
  }
}
