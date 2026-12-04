import { describe, expect, it } from 'vitest'

import type { AccountSecrets, ProviderAccount } from '../providers/accounts.js'
import type { UpstreamMeter } from '../providers/provider-client.js'
import { createMeterReader } from './meters.js'

const METERS: readonly UpstreamMeter[] = [
  { meter: 'rolling', percent: 30, status: 'ok', resetsAt: '2026-11-21T15:00:00.000Z' },
  { meter: 'weekly', percent: 100, status: 'rate-limited', resetsAt: '2026-11-23T00:00:00.000Z' },
]

const accountOf = (id: string, label: string): ProviderAccount => ({
  id,
  provider: 'opencode-go',
  label,
  authMethod: 'api-key',
  billing: 'subscription',
  status: 'ok',
  statusReason: null,
  config: {},
  expiresAt: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  models: [],
})

const secretsOf = (id: string, secret: string): AccountSecrets => ({
  id,
  provider: 'opencode-go',
  authMethod: 'api-key',
  secret,
  refresh: null,
  expiresAt: null,
  oauthMeta: {},
})

/** The reader talks to the account store and one endpoint; both are answered here, so no key ever leaves the process. */
const readerOf = (options: {
  readonly accounts: readonly ProviderAccount[]
  readonly secrets?: Readonly<Record<string, string | undefined>>
  readonly fetchMeters?: (key: string) => Promise<readonly UpstreamMeter[] | undefined>
}) => {
  const asked: string[] = []

  return {
    asked,
    reader: createMeterReader({
      ownerId: 'owner-1',
      accounts: {
        list: async () => options.accounts,
        secrets: async (id) => {
          const secret = (options.secrets ?? {})[id]

          return secret === undefined ? undefined : secretsOf(id, secret)
        },
      },
      fetchMeters: async (key) => {
        asked.push(key)

        return options.fetchMeters === undefined ? METERS : options.fetchMeters(key)
      },
    }),
  }
}

describe('createMeterReader', () => {
  it('reads every connected account, labelled by the store', async () => {
    const { reader, asked } = readerOf({
      accounts: [accountOf('key-1', 'Work'), accountOf('key-2', 'Personal')],
      secrets: { 'key-1': 'sk-one', 'key-2': 'sk-two' },
    })

    await expect(reader.of()).resolves.toEqual({
      credentials: [
        { loginId: 'key-1', label: 'Work', meters: METERS },
        { loginId: 'key-2', label: 'Personal', meters: METERS },
      ],
      unread: 0,
    })
    expect(asked).toEqual(['sk-one', 'sk-two'])
  })

  it('counts an account it could not read instead of drawing a full meter', async () => {
    const { reader } = readerOf({
      accounts: [accountOf('key-1', 'Work'), accountOf('key-2', 'Personal'), accountOf('key-3', 'Spare')],
      // An account whose secret is gone is one the store can no longer open.
      secrets: { 'key-1': 'sk-one' },
      fetchMeters: async (key) => (key === 'sk-one' ? METERS : undefined),
    })

    await expect(reader.of()).resolves.toEqual({
      credentials: [{ loginId: 'key-1', label: 'Work', meters: METERS }],
      unread: 2,
    })
  })

  it('answers nothing when no account is connected', async () => {
    const { reader } = readerOf({ accounts: [] })

    await expect(reader.of()).resolves.toEqual({ credentials: [], unread: 0 })
  })

  it('asks only the provider that publishes meters, and leaves a metered key unasked', async () => {
    const { reader, asked } = readerOf({
      accounts: [
        accountOf('key-1', 'Go'),
        { ...accountOf('key-2', 'Anthropic'), provider: 'anthropic', billing: 'metered' },
      ],
      secrets: { 'key-1': 'sk-go', 'key-2': 'sk-ant' },
    })

    const report = await reader.of()

    expect(report.credentials.map((entry) => entry.loginId)).toEqual(['key-1'])
    // One request, for the plan that reports windows: a metered key has none to report.
    expect(asked).toEqual(['sk-go'])
  })
})
