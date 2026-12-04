import { describe, expect, it } from 'vitest'

import { EMPTY_APPROVAL_POLICY } from '../approvals/policy.js'
import type { UpstreamMeter } from '../providers/provider-client.js'
import type { ProviderLogin } from '../providers/provider-repository.js'
import { createMeterReader } from './meters.js'

const METERS: readonly UpstreamMeter[] = [
  { meter: 'rolling', percent: 30, status: 'ok', resetsAt: '2026-11-21T15:00:00.000Z' },
  { meter: 'weekly', percent: 100, status: 'rate-limited', resetsAt: '2026-11-23T00:00:00.000Z' },
]

const loginOf = (id: string, label: string): ProviderLogin => ({
  id,
  provider: 'opencode-go',
  label,
  config: {},
  billing: 'subscription',
  createdAt: '2026-11-01T00:00:00.000Z',
})

/** The reader talks to two stores and one endpoint; all three are answered here, so no key ever leaves the process. */
const readerOf = (options: {
  readonly logins: readonly ProviderLogin[]
  readonly linked: readonly string[]
  readonly allowAll?: boolean
  readonly keys?: Readonly<Record<string, string | undefined>>
  readonly fetchMeters?: (key: string) => Promise<readonly UpstreamMeter[] | undefined>
}) => {
  const asked: string[] = []

  return {
    asked,
    reader: createMeterReader({
      ownerId: 'owner-1',
      providers: {
        logins: async () => options.logins,
        key: async (_ownerId, id) => (options.keys ?? {})[id],
        workspaceProviders: async () => ({
          loginIds: options.linked,
          allowedModels: [],
          allowAllModels: false,
        }),
      },
      workspaces: {
        find: async () => ({
          id: 'workspace-1',
          name: 'Platform',
          description: '',
          isDefault: false,
          allowAll: options.allowAll === true,
          approvalPolicy: EMPTY_APPROVAL_POLICY,
          archivedAt: null,
          position: 0,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        }),
      },
      fetchMeters: async (key) => {
        asked.push(key)

        return options.fetchMeters === undefined ? METERS : options.fetchMeters(key)
      },
    }),
  }
}

describe('createMeterReader', () => {
  it('reads the meters of the keys the workspace links, labelled by the store', async () => {
    const { reader, asked } = readerOf({
      logins: [loginOf('key-1', 'Work'), loginOf('key-2', 'Personal')],
      linked: ['key-1'],
      keys: { 'key-1': 'sk-one', 'key-2': 'sk-two' },
    })

    await expect(reader.of('workspace-1')).resolves.toEqual({
      credentials: [{ loginId: 'key-1', label: 'Work', meters: METERS }],
      unread: 0,
    })
    // Only the linked key was asked, and only its own key was sent.
    expect(asked).toEqual(['sk-one'])
  })

  it('reads every stored key of a workspace that reaches everything', async () => {
    const { reader, asked } = readerOf({
      logins: [loginOf('key-1', 'Work'), loginOf('key-2', 'Personal')],
      linked: [],
      allowAll: true,
      keys: { 'key-1': 'sk-one', 'key-2': 'sk-two' },
    })

    const report = await reader.of('workspace-1')

    expect(report.credentials.map((entry) => entry.label)).toEqual(['Work', 'Personal'])
    expect(asked).toHaveLength(2)
  })

  it('counts a key it could not read instead of drawing a full meter', async () => {
    const { reader } = readerOf({
      logins: [loginOf('key-1', 'Work'), loginOf('key-2', 'Personal'), loginOf('key-3', 'Spare')],
      linked: ['key-1', 'key-2', 'key-3'],
      // A key whose value is gone is one the store can no longer open.
      keys: { 'key-1': 'sk-one' },
      fetchMeters: async (key) => (key === 'sk-one' ? METERS : undefined),
    })

    await expect(reader.of('workspace-1')).resolves.toEqual({
      credentials: [{ loginId: 'key-1', label: 'Work', meters: METERS }],
      unread: 2,
    })
  })

  it('answers nothing for a workspace it does not know', async () => {
    const reader = createMeterReader({
      ownerId: 'owner-1',
      providers: {
        logins: async () => [],
        key: async () => undefined,
        workspaceProviders: async () => undefined,
      },
      workspaces: { find: async () => undefined },
      fetchMeters: async () => METERS,
    })

    await expect(reader.of('workspace-1')).resolves.toEqual({ credentials: [], unread: 0 })
  })
})
