import { AppError } from '../errors.js'
import type { ProviderConfig } from '../providers/catalog.js'
import { providerDescriptor } from '../providers/catalog.js'
import { splitModel } from '../providers/model-id.js'
import type { AgentProfile, ThinkingLevel } from './agent-repository.js'
import { THINKING_LEVELS } from './agent-repository.js'

/** The model an agent runs when it names none: cheap, fast and reasoning, on the provider every install starts with. */
export const DEFAULT_MODEL_ID = 'opencode-go/deepseek-v4.1-flash'

const KEY_SEPARATOR = '~'

/**
 * The model-runtime provider id of one stored login: `<provider>~<credential id>`. Each login is registered as its own
 * provider, so a conversation names the key it is paid by through its model reference; pi-durable has no
 * per-conversation credential otherwise.
 */
export const providerIdFor = (provider: string, credentialId: string): string =>
  `${provider}${KEY_SEPARATOR}${credentialId}`

/** The stored login a model-runtime provider id names, or `undefined` for a bare provider id. */
export const credentialIdOf = (providerId: string): string | undefined => {
  const at = providerId.indexOf(KEY_SEPARATOR)

  return at <= 0 ? undefined : providerId.slice(at + 1)
}

/** What a workspace makes available to its agents. */
export interface WorkspaceReach {
  /** "Reach every capability": every key the owner stored and every model. */
  readonly allowAll: boolean
  /** Keys linked on the workspace's Providers tab. */
  readonly loginIds: readonly string[]
  readonly allowAllModels: boolean
  readonly allowedModels: readonly string[]
}

/** One stored login, as validation sees it: which provider it reaches, with which settings. */
export interface LoginRef {
  readonly id: string
  readonly provider: string
  readonly config: ProviderConfig
}

/** The owner's stored logins, newest first, and the provider-qualified models the installed catalog serves. */
export interface KeyCatalog {
  readonly logins: readonly LoginRef[]
  readonly modelIds: ReadonlySet<string>
}

export interface RunSettings {
  readonly model: { readonly provider: string; readonly modelId: string }
  readonly thinkingLevel: ThinkingLevel
  readonly credentialId: string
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

/** A provider's display name, so a refusal says "Anthropic" rather than an id nobody configured by hand. */
const providerName = (provider: string): string => providerDescriptor(provider)?.name ?? provider

const loginOf = (credentialId: string, keys: KeyCatalog): LoginRef | undefined =>
  keys.logins.find((login) => login.id === credentialId)

const keyUsable = (credentialId: string, reach: WorkspaceReach, keys: KeyCatalog): boolean =>
  loginOf(credentialId, keys) !== undefined && (reach.allowAll || reach.loginIds.includes(credentialId))

const modelAllowed = (modelId: string, reach: WorkspaceReach): boolean =>
  reach.allowAll || reach.allowAllModels || reach.allowedModels.includes(modelId)

/** A model runs only on a login of the provider that serves it; a key of another provider cannot pay for it. */
const mismatch = (login: LoginRef | undefined, modelId: string): boolean => {
  const model = splitModel(modelId)

  return login !== undefined && model !== undefined && login.provider !== model.provider
}

/**
 * Refuses settings an agent could never run with, at the moment they are saved rather than at the first message: a key
 * the workspace does not link, a model the workspace does not allow, one no installed provider serves, or a model and a
 * key that belong to two different providers.
 */
export const validateRunSettings = (
  settings: { readonly credentialId?: string | null | undefined; readonly modelId?: string | null | undefined },
  reach: WorkspaceReach,
  keys: KeyCatalog,
): void => {
  const { credentialId, modelId } = settings
  if (credentialId !== undefined && credentialId !== null && !keyUsable(credentialId, reach, keys)) {
    throw new AppError('That key is not linked to this workspace. Link it on the workspace’s Providers tab first.', {
      statusCode: 400,
      code: 'AGENT_KEY_NOT_LINKED',
    })
  }
  if (modelId === undefined || modelId === null) return

  if (!keys.modelIds.has(modelId)) {
    throw new AppError(`${modelId} is not a model in the installed catalog. Refresh the provider’s models first.`, {
      statusCode: 400,
      code: 'AGENT_MODEL_UNKNOWN',
    })
  }
  if (!modelAllowed(modelId, reach)) {
    throw new AppError(`${modelId} is not allowed in this workspace. Allow it on the Providers tab first.`, {
      statusCode: 400,
      code: 'AGENT_MODEL_NOT_ALLOWED',
    })
  }
  const login = credentialId === undefined || credentialId === null ? undefined : loginOf(credentialId, keys)
  if (login !== undefined && mismatch(login, modelId)) {
    const provider = splitModel(modelId)?.provider ?? modelId
    throw new AppError(
      `A ${providerName(login.provider)} key cannot run ${modelId}: the model belongs to ${providerName(provider)}.`,
      { statusCode: 400, code: 'AGENT_MODEL_PROVIDER_MISMATCH' },
    )
  }
}

const modelUsable = (modelId: string, reach: WorkspaceReach, keys: KeyCatalog): boolean =>
  keys.modelIds.has(modelId) && modelAllowed(modelId, reach)

/**
 * Which of a conversation's overrides the workspace no longer honours: a key it stopped linking, a model it stopped
 * allowing or the catalog stopped serving. Switching the agent is when they are re-checked, so the next message starts
 * from settings that can actually run rather than failing at the first request.
 */
export const unusableOverrides = (
  overrides: RunSettingsOverrides,
  reach: WorkspaceReach,
  keys: KeyCatalog,
): RunSettingsOverrideKey[] => {
  const unusable: RunSettingsOverrideKey[] = []
  if (overrides.credentialId !== null && !keyUsable(overrides.credentialId, reach, keys)) {
    unusable.push('credentialId')
  }
  if (overrides.modelId !== null && !modelUsable(overrides.modelId, reach, keys)) unusable.push('modelId')
  const login = overrides.credentialId === null ? undefined : loginOf(overrides.credentialId, keys)
  if (login !== undefined && overrides.modelId !== null && mismatch(login, overrides.modelId)) {
    unusable.push('credentialId')
  }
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
  reach: WorkspaceReach,
  keys: KeyCatalog,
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
  validateRunSettings({ credentialId: settings.credentialId }, reach, keys)
  for (const modelId of settings.allowedModels) validateRunSettings({ modelId }, reach, keys)
  validateRunSettings({ credentialId: settings.credentialId, modelId: settings.modelId }, reach, keys)
}

/**
 * What a run uses, filling the agent's gaps: its own key when the workspace still links it and it reaches the model's
 * provider, else the newest linked key of that provider (a workspace that reaches everything uses every key the owner
 * stored); its own model, else the default. Refuses with a message that says what to do, because the alternative is a
 * run that fails somewhere nobody looks.
 */
export const resolveRunSettings = (agent: AgentProfile, reach: WorkspaceReach, keys: KeyCatalog): RunSettings => {
  const modelId = agent.modelId ?? DEFAULT_MODEL_ID
  const model = splitModel(modelId)
  if (model === undefined) {
    throw new AppError(`${modelId} is not a provider-qualified model id. Pick a model on the Providers tab.`, {
      statusCode: 409,
      code: 'AGENT_MODEL_UNKNOWN',
    })
  }

  const usable = (login: LoginRef): boolean =>
    (reach.allowAll || reach.loginIds.includes(login.id)) && login.provider === model.provider
  const own = agent.credentialId === null ? undefined : loginOf(agent.credentialId, keys)
  const credential = own !== undefined && usable(own) ? own : keys.logins.find(usable)

  if (credential === undefined) {
    throw new AppError(
      `No ${providerName(model.provider)} key reaches this agent. Add one in Settings → Credentials, then link it on the workspace’s Providers tab.`,
      { statusCode: 409, code: 'AGENT_NO_KEY' },
    )
  }
  if (!modelAllowed(modelId, reach)) {
    throw new AppError(`This agent runs ${modelId}, which the workspace does not allow. Allow it on the Providers tab.`, {
      statusCode: 409,
      code: 'AGENT_MODEL_NOT_ALLOWED',
    })
  }

  return {
    model: { provider: providerIdFor(model.provider, credential.id), modelId: model.modelId },
    thinkingLevel: agent.thinkingLevel,
    credentialId: credential.id,
  }
}
