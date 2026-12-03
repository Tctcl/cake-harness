import { describe, expect, it } from 'vitest'

import type { AgentProfile } from './agent-repository.js'
import {
  credentialIdOf,
  mergeRunSettings,
  providerIdFor,
  resolveRunSettings,
  validateRunSettings,
  validateSubagentRunSettings,
} from './run-settings.js'
import type { KeyCatalog, WorkspaceReach } from './run-settings.js'
import { EMPTY_APPROVAL_POLICY } from '../approvals/policy.js'

const agent = (overrides: Partial<AgentProfile> = {}): AgentProfile => ({
  id: 'agent-1',
  kind: 'agent',
  workspaceId: 'ws-1',
  name: 'Coder',
  description: '',
  isDefault: false,
  allowAll: true,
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

const reach = (overrides: Partial<WorkspaceReach> = {}): WorkspaceReach => ({
  allowAll: false,
  loginIds: [],
  allowAllModels: false,
  allowedModels: [],
  ...overrides,
})

/** Three stored keys, newest first: two on OpenCode Go and one on Anthropic. */
const keys: KeyCatalog = {
  logins: [
    { id: 'new', provider: 'opencode-go', config: {} },
    { id: 'old', provider: 'opencode-go', config: {} },
    { id: 'claude', provider: 'anthropic', config: {} },
  ],
  modelIds: new Set([
    'opencode-go/deepseek-v4.1-flash',
    'opencode-go/kimi-k3',
    'anthropic/claude-sonnet-4',
  ]),
}

describe('provider ids', () => {
  it('round-trips a key id through its provider id, and leaves a bare provider alone', () => {
    expect(providerIdFor('opencode-go', 'abc')).toBe('opencode-go~abc')
    expect(credentialIdOf('opencode-go~abc')).toBe('abc')
    expect(credentialIdOf('opencode-go')).toBeUndefined()
    expect(credentialIdOf('anthropic~abc')).toBe('abc')
  })
})

describe('mergeRunSettings', () => {
  it('overlays only the fields a conversation overrides and leaves the agent unchanged', () => {
    const profile = agent({ credentialId: 'old', modelId: 'opencode-go/kimi-k3', thinkingLevel: 'low' })
    const merged = mergeRunSettings(profile, { credentialId: 'new', thinkingLevel: 'high' })

    expect(merged).toMatchObject({ credentialId: 'new', modelId: 'opencode-go/kimi-k3', thinkingLevel: 'high' })
    expect(profile).toMatchObject({ credentialId: 'old', modelId: 'opencode-go/kimi-k3', thinkingLevel: 'low' })
  })

  it('uses the agent setting wherever a conversation override is null or omitted', () => {
    const profile = agent({ credentialId: 'old', modelId: 'opencode-go/kimi-k3', thinkingLevel: 'medium' })

    expect(mergeRunSettings(profile)).toEqual(profile)
    expect(
      mergeRunSettings(profile, { credentialId: null, modelId: null, thinkingLevel: null }),
    ).toEqual(profile)
  })
})

describe('resolveRunSettings', () => {
  it('uses the agent s own key, model and thinking level when the workspace allows them', () => {
    const settings = resolveRunSettings(
      agent({ credentialId: 'old', modelId: 'opencode-go/kimi-k3', thinkingLevel: 'high' }),
      reach({ loginIds: ['old'], allowedModels: ['opencode-go/kimi-k3'] }),
      keys,
    )

    expect(settings).toEqual({
      model: { provider: 'opencode-go~old', modelId: 'kimi-k3' },
      thinkingLevel: 'high',
      credentialId: 'old',
    })
  })

  it('falls back to the newest key the workspace links, then to the default model', () => {
    const settings = resolveRunSettings(agent(), reach({ loginIds: ['old', 'new'], allowAllModels: true }), keys)

    expect(settings.model).toEqual({ provider: 'opencode-go~new', modelId: 'deepseek-v4.1-flash' })
  })

  it('lets a workspace that reaches everything use the owner s newest key and any model', () => {
    expect(resolveRunSettings(agent(), reach({ allowAll: true }), keys).credentialId).toBe('new')
  })

  it('ignores an agent key the workspace no longer links instead of running with it', () => {
    expect(resolveRunSettings(agent({ credentialId: 'old' }), reach({ loginIds: ['new'], allowAllModels: true }), keys)
      .credentialId).toBe('new')
  })

  it('pays for a model with a key of the provider that serves it, not the workspace s newest key', () => {
    const settings = resolveRunSettings(
      agent({ modelId: 'anthropic/claude-sonnet-4' }),
      reach({ loginIds: ['new', 'claude'], allowAllModels: true }),
      keys,
    )

    expect(settings).toEqual({
      model: { provider: 'anthropic~claude', modelId: 'claude-sonnet-4' },
      thinkingLevel: 'low',
      credentialId: 'claude',
    })
  })

  it('refuses with what to do when no key of the model s provider reaches the agent', () => {
    expect(() => resolveRunSettings(agent(), reach(), keys)).toThrow(expect.objectContaining({ code: 'AGENT_NO_KEY' }))
    expect(() => resolveRunSettings(agent(), reach({ allowAll: true }), { ...keys, logins: [] })).toThrow(
      /Settings → Credentials/,
    )
    expect(() =>
      resolveRunSettings(
        agent({ modelId: 'anthropic/claude-sonnet-4' }),
        reach({ allowAll: true }),
        { ...keys, logins: keys.logins.filter((login) => login.provider === 'opencode-go') },
      ),
    ).toThrow(/No Anthropic key reaches this agent/)
  })

  it('refuses a model the workspace does not allow', () => {
    expect(() =>
      resolveRunSettings(agent({ modelId: 'opencode-go/kimi-k3' }), reach({ loginIds: ['new'] }), keys),
    ).toThrow(expect.objectContaining({ code: 'AGENT_MODEL_NOT_ALLOWED', statusCode: 409 }))
  })

  it('refuses a model id that names no provider', () => {
    expect(() => resolveRunSettings(agent({ modelId: 'kimi-k3' }), reach({ allowAll: true }), keys)).toThrow(
      expect.objectContaining({ code: 'AGENT_MODEL_UNKNOWN' }),
    )
  })
})

describe('validateSubagentRunSettings', () => {
  it('requires a unique allowed list containing the default and validates every model and the key', () => {
    const valid = {
      credentialId: 'new',
      modelId: 'opencode-go/deepseek-v4.1-flash',
      allowedModels: ['opencode-go/deepseek-v4.1-flash', 'opencode-go/kimi-k3'],
    }
    expect(() => validateSubagentRunSettings(
      valid,
      reach({ loginIds: ['new'], allowedModels: valid.allowedModels }),
      keys,
    )).not.toThrow()
    expect(() => validateSubagentRunSettings(
      { ...valid, modelId: 'opencode-go/gpt-1', allowedModels: ['opencode-go/deepseek-v4.1-flash'] },
      reach({ loginIds: ['new'], allowAllModels: true }),
      keys,
    )).toThrow(expect.objectContaining({ code: 'SUBAGENT_DEFAULT_MODEL_NOT_ALLOWED' }))
    expect(() => validateSubagentRunSettings(
      { ...valid, allowedModels: ['opencode-go/deepseek-v4.1-flash', 'opencode-go/deepseek-v4.1-flash'] },
      reach({ loginIds: ['new'], allowAllModels: true }),
      keys,
    )).toThrow(expect.objectContaining({ code: 'SUBAGENT_MODELS_INVALID' }))
    expect(() => validateSubagentRunSettings(
      valid,
      reach({ loginIds: ['new'], allowedModels: ['opencode-go/deepseek-v4.1-flash'] }),
      keys,
    )).toThrow(expect.objectContaining({ code: 'AGENT_MODEL_NOT_ALLOWED' }))
  })

  it('refuses a default model the sub agent s own key cannot pay for', () => {
    expect(() => validateSubagentRunSettings(
      { credentialId: 'claude', modelId: 'opencode-go/kimi-k3', allowedModels: ['opencode-go/kimi-k3'] },
      reach({ loginIds: ['claude'], allowedModels: ['opencode-go/kimi-k3'] }),
      keys,
    )).toThrow(expect.objectContaining({ code: 'AGENT_MODEL_PROVIDER_MISMATCH' }))
  })
})

describe('validateRunSettings', () => {
  it('accepts a linked key and an allowed, known model, and leaves unset fields alone', () => {
    expect(() =>
      validateRunSettings(
        { credentialId: 'new', modelId: 'opencode-go/kimi-k3' },
        reach({ loginIds: ['new'], allowedModels: ['opencode-go/kimi-k3'] }),
        keys,
      ),
    ).not.toThrow()
    expect(() => validateRunSettings({}, reach(), keys)).not.toThrow()
    expect(() => validateRunSettings({ credentialId: null, modelId: null }, reach(), keys)).not.toThrow()
  })

  it('names the problem: an unlinked key, an unknown model, a disallowed model', () => {
    expect(() => validateRunSettings({ credentialId: 'old' }, reach({ loginIds: ['new'] }), keys)).toThrow(
      expect.objectContaining({ code: 'AGENT_KEY_NOT_LINKED', statusCode: 400 }),
    )
    expect(() => validateRunSettings({ modelId: 'opencode-go/gpt-1' }, reach({ allowAllModels: true }), keys)).toThrow(
      expect.objectContaining({ code: 'AGENT_MODEL_UNKNOWN' }),
    )
    expect(() => validateRunSettings({ modelId: 'opencode-go/kimi-k3' }, reach(), keys)).toThrow(
      expect.objectContaining({ code: 'AGENT_MODEL_NOT_ALLOWED' }),
    )
  })

  it('refuses a key and a model of two different providers', () => {
    expect(() =>
      validateRunSettings(
        { credentialId: 'claude', modelId: 'opencode-go/kimi-k3' },
        reach({ loginIds: ['claude'], allowAllModels: true }),
        keys,
      ),
    ).toThrow(expect.objectContaining({ code: 'AGENT_MODEL_PROVIDER_MISMATCH', statusCode: 400 }))
  })
})
