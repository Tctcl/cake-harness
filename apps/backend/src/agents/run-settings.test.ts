import { describe, expect, it } from 'vitest'

import type { AgentProfile } from './agent-repository.js'
import {
  accountIdOf,
  DEFAULT_MODEL_KEY,
  mergeRunSettings,
  modelCatalogOf,
  providerIdFor,
  resolveRunSettings,
  ROUTER_PROVIDER,
  unusableOverrides,
  validateRunSettings,
  validateSubagentRunSettings,
} from './run-settings.js'
import type { GlobalModel } from '../providers/model-list.js'
import { EMPTY_APPROVAL_POLICY } from '../approvals/policy.js'

const agent = (overrides: Partial<AgentProfile> = {}): AgentProfile => ({
  id: 'agent-1',
  kind: 'agent',
  ownerId: 'user-1',
  workspaceId: 'ws-1',
  projectId: null,
  name: 'Coder',
  description: '',
  isDefault: false,
  allowAll: true,
  callableByAll: false,
  systemPromptAppend: '',
  instructions: '',
  credentialId: null,
  modelId: null,
  thinkingLevel: 'low',
  approvalPolicy: EMPTY_APPROVAL_POLICY,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
})

const model = (key: string, active = true, accountCount = 2): GlobalModel => ({
  key,
  name: key,
  vendor: key.split(':')[0] ?? 'other',
  contextWindow: 200_000,
  maxOutput: 8_192,
  active,
  offerings: Array.from({ length: accountCount }, (_, index) => ({
    accountId: `account-${index}`,
    label: `key ${index}`,
    provider: 'opencode-go',
    billing: 'subscription' as const,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    modelId: key,
    createdAt: '2026-01-01T00:00:00.000Z',
  })),
})

/** The one merged list: two models offered by accounts, one deactivated, one whose accounts are gone. */
const catalog = modelCatalogOf([
  model('deepseek:deepseek-v4.1-flash'),
  model('anthropic:claude-fable-5'),
  model('openai:gpt-6.1-sol', false),
  model('deepseek:deepseek-v4-pro', true, 0),
])

describe('provider ids', () => {
  it('round-trips an account id through its provider id, and leaves a bare provider alone', () => {
    expect(providerIdFor('opencode-go', 'abc')).toBe('opencode-go~abc')
    expect(accountIdOf('opencode-go~abc')).toBe('abc')
    expect(accountIdOf('opencode-go')).toBeUndefined()
    expect(accountIdOf('anthropic~abc')).toBe('abc')
  })
})

describe('resolveRunSettings', () => {
  it('resolves an agent’s own model to the router, with the model key as its id', () => {
    const settings = resolveRunSettings(agent({ modelId: 'anthropic:claude-fable-5' }), catalog)

    expect(settings).toEqual({
      model: { provider: ROUTER_PROVIDER, modelId: 'anthropic:claude-fable-5' },
      thinkingLevel: 'low',
    })
  })

  it('falls back to the install’s default model', () => {
    expect(resolveRunSettings(agent(), catalog).model.modelId).toBe(DEFAULT_MODEL_KEY)
  })

  it('keeps running a model the user deactivated, because a conversation that already names it must not brick', () => {
    expect(resolveRunSettings(agent({ modelId: 'openai:gpt-6.1-sol' }), catalog).model.modelId).toBe('openai:gpt-6.1-sol')
  })

  it('refuses a model whose every account is gone, naming the model and where to go', () => {
    expect(() => resolveRunSettings(agent({ modelId: 'deepseek:deepseek-v4-pro' }), catalog)).toThrow(
      expect.objectContaining({ code: 'MODEL_NO_ACCOUNT' }),
    )
  })

  it('refuses a model Cake does not know', () => {
    expect(() => resolveRunSettings(agent({ modelId: 'opencode-go/kimi-k3' }), catalog)).toThrow(
      expect.objectContaining({ code: 'MODEL_UNKNOWN' }),
    )
  })
})

describe('validateRunSettings', () => {
  it('accepts nothing to check and a model that can run', () => {
    expect(() => validateRunSettings({}, catalog)).not.toThrow()
    expect(() => validateRunSettings({ credentialId: null, modelId: null }, catalog)).not.toThrow()
    expect(() => validateRunSettings({ modelId: 'deepseek:deepseek-v4.1-flash' }, catalog)).not.toThrow()
  })

  it('refuses an unknown model, with the code the editor shows inline', () => {
    expect(() => validateRunSettings({ modelId: 'opencode-go/gpt-1' }, catalog)).toThrow(
      expect.objectContaining({ code: 'MODEL_UNKNOWN' }),
    )
  })

  it('refuses a deactivated model for a new selection, and says where it is turned back on', () => {
    expect(() => validateRunSettings({ modelId: 'openai:gpt-6.1-sol' }, catalog)).toThrow(
      expect.objectContaining({ code: 'MODEL_DEACTIVATED', message: expect.stringContaining('Settings → Providers') }),
    )
  })

  it('refuses a model no account offers any more', () => {
    expect(() => validateRunSettings({ modelId: 'deepseek:deepseek-v4-pro' }, catalog)).toThrow(
      expect.objectContaining({ code: 'MODEL_NO_ACCOUNT' }),
    )
  })
})

describe('unusableOverrides', () => {
  it('does not clear a deactivated model: the person chose it and it still runs', () => {
    expect(unusableOverrides({ credentialId: null, modelId: 'openai:gpt-6.1-sol', thinkingLevel: null }, catalog)).toEqual([])
  })

  it('clears a model the catalog stopped serving, and a thinking level it does not know', () => {
    expect(
      unusableOverrides({ credentialId: null, modelId: 'gone:model', thinkingLevel: 'enormous' as never }, catalog),
    ).toEqual(['modelId', 'thinkingLevel'])
  })
})

describe('validateSubagentRunSettings', () => {
  const settings = (overrides: Partial<{ modelId: string; allowedModels: string[] }> = {}): {
    credentialId: string | null
    modelId: string
    allowedModels: string[]
  } => ({
    credentialId: null,
    modelId: 'deepseek:deepseek-v4.1-flash',
    allowedModels: ['deepseek:deepseek-v4.1-flash'],
    ...overrides,
  })

  it('accepts a ceiling whose default is inside it', () => {
    expect(() => validateSubagentRunSettings(settings(), catalog)).not.toThrow()
  })

  it('refuses a repeated ceiling, an empty one, and a default outside it', () => {
    expect(() =>
      validateSubagentRunSettings(settings({ allowedModels: ['deepseek:deepseek-v4.1-flash', 'deepseek:deepseek-v4.1-flash'] }), catalog),
    ).toThrow(expect.objectContaining({ code: 'SUBAGENT_MODELS_INVALID' }))
    expect(() => validateSubagentRunSettings(settings({ allowedModels: [] }), catalog)).toThrow(
      expect.objectContaining({ code: 'SUBAGENT_MODELS_INVALID' }),
    )
    expect(() =>
      validateSubagentRunSettings(settings({ modelId: 'anthropic:claude-fable-5' }), catalog),
    ).toThrow(expect.objectContaining({ code: 'SUBAGENT_DEFAULT_MODEL_NOT_ALLOWED' }))
  })

  it('refuses a ceiling member the merged list does not serve', () => {
    expect(() =>
      validateSubagentRunSettings(settings({ allowedModels: ['deepseek:deepseek-v4.1-flash', 'gone:model'] }), catalog),
    ).toThrow(expect.objectContaining({ code: 'MODEL_UNKNOWN' }))
  })
})

describe('mergeRunSettings', () => {
  it('keeps the agent’s setting when an override is null', () => {
    const merged = mergeRunSettings(agent({ modelId: 'anthropic:claude-fable-5' }), { modelId: null, thinkingLevel: 'high' })

    expect(merged.modelId).toBe('anthropic:claude-fable-5')
    expect(merged.thinkingLevel).toBe('high')
  })
})
