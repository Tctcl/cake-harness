import { describe, expect, it } from 'vitest'

import type { ProviderAccount } from './provider-api.ts'
import { providerLabelOf } from './provider-label.ts'

const account = (overrides: Partial<ProviderAccount> = {}): ProviderAccount => ({
  id: '2b326662-aaaa-4bbb-8ccc-1234567890ab',
  provider: 'opencode-go',
  providerName: 'OpenCode Go',
  label: 'Work plan',
  authMethod: 'oauth',
  billing: 'subscription',
  status: 'ok',
  statusReason: null,
  config: {},
  expiresAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  modelCount: 3,
  costClass: 'estimated',
  quota: null,
  ...overrides,
})

describe('providerLabelOf', () => {
  it('names the account whose id the run reported', () => {
    const id = `opencode-go~${account().id}`

    expect(providerLabelOf(id, [account()])).toBe('Work plan')
    // The provider in the id is the account's own; another install's row with the same id is still the same account.
    expect(providerLabelOf(`anthropic~${account().id}`, [account()])).toBe('Work plan')
  })

  it('falls back to the provider name when the account has no label of its own', () => {
    expect(providerLabelOf(`opencode-go~${account().id}`, [account({ label: '   ' })])).toBe('OpenCode Go')
  })

  it('leaves an id that names no account alone, so a bare provider still reads as one', () => {
    expect(providerLabelOf('router', [account()])).toBe('router')
    expect(providerLabelOf('router', [])).toBe('router')
  })

  it('shows the raw id when the account is gone, rather than guessing at a name', () => {
    const id = 'opencode-go~removed-account'

    expect(providerLabelOf(id, [account()])).toBe(id)
  })
})
