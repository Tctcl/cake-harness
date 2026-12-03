import { randomUUID } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import type { ArtifactApi, ArtifactSummary } from '../artifacts/api.js'
import { AppError } from '../errors.js'
import { createShareApi } from './api.js'
import type { ShareLink, ShareLinkInput, ShareLinkView } from './share-link-repository.js'
import { mintShareToken } from './share-token.js'
import type { SharedMessage } from './shared-message.js'

const OWNER = '00000000-0000-4000-8000-000000000001'
const OTHER_OWNER = '00000000-0000-4000-8000-000000000002'
const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
const OTHER_THREAD_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'
const ARTIFACT_ID = '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f'
const NOW = Date.parse('2026-01-01T00:00:00.000Z')

const artifactOf = (overrides: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id: ARTIFACT_ID,
  name: 'build.png',
  mimeType: 'image/png',
  kind: 'image',
  size: 1024,
  callId: 'call-1',
  createdBy: 'agent',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

/** The owner-scoped half of the artifact api: another owner's file is, by contract, not found. */
const artifactsOf = (owner: string, found: readonly ArtifactSummary[] = [artifactOf()]) => {
  const owned = new Map(found.map((artifact) => [artifact.id, artifact]))

  return {
    find: async (id: string) => (owner === OWNER ? owned.get(id) : undefined),
    content: async (id: string) => (owner === OWNER && owned.has(id) ? new Uint8Array([1, 2, 3]) : undefined),
  } satisfies Pick<ArtifactApi, 'find' | 'content'>
}

/** A repository that keeps its rows in memory: the shape the api relies on, without a server. */
const linksOf = () => {
  const rows: ShareLink[] = []
  const stored = {
    async create(createdBy: string, input: ShareLinkInput): Promise<ShareLink> {
      const link: ShareLink = {
        id: randomUUID(),
        token: mintShareToken(),
        kind: input.kind,
        targetId: input.targetId,
        entryIds: input.entryIds ?? null,
        createdBy,
        createdAt: new Date(NOW),
        expiresAt: input.expiresAt,
        revokedAt: null,
      }
      rows.push(link)

      return link
    },
    async list(createdBy: string): Promise<ShareLinkView[]> {
      return rows
        .filter((row) => row.createdBy === createdBy)
        .map((row) => ({ ...row, targetName: row.kind === 'artifact' ? 'build.png' : 'Build the thing' }))
    },
    async revoke(createdBy: string, id: string): Promise<boolean> {
      const row = rows.find((candidate) => candidate.id === id && candidate.createdBy === createdBy)
      if (row === undefined || row.revokedAt !== null) return false
      const revoked = { ...row, revokedAt: new Date(NOW) }
      rows.splice(rows.indexOf(row), 1, revoked)

      return true
    },
    async findByToken(token: string): Promise<ShareLink | undefined> {
      return rows.find((row) => row.token === token)
    },
  }

  return { rows, stored }
}

const ALL_MESSAGES: SharedMessage[] = [
  { id: 1, role: 'user', text: 'Look at the build' },
  { id: 2, role: 'assistant', text: 'It failed.' },
  { id: 3, role: 'user', text: 'And now?' },
  { id: 4, role: 'assistant', text: 'Green again.' },
]

const apiOf = (
  options: {
    readonly owner?: string
    readonly artifacts?: ReturnType<typeof artifactsOf>
    readonly now?: () => number
  } = {},
) => {
  const links = linksOf()
  const artifacts = options.artifacts ?? artifactsOf(options.owner ?? OWNER)
  const api = createShareApi({
    ownerId: options.owner ?? OWNER,
    links: links.stored,
    artifacts,
    threadOwner: async (id) => (id === THREAD_ID ? OWNER : id === OTHER_THREAD_ID ? OTHER_OWNER : undefined),
    threadTitle: async (id) => (id === THREAD_ID || id === OTHER_THREAD_ID ? 'Build the thing' : undefined),
    messages: async (_id, entryIds) => ({
      messages: entryIds === null
        ? ALL_MESSAGES
        : ALL_MESSAGES.filter((message) => entryIds.includes(message.id)),
      truncated: false,
    }),
    now: options.now ?? (() => NOW),
  })

  return { api, rows: links.rows }
}

const failureOf = async (work: () => Promise<unknown>): Promise<AppError> => {
  try {
    await work()
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }

  throw new Error('the call was expected to fail')
}

describe('creating a share link', () => {
  it('shares an artifact of its own owner, and names it in the answer', async () => {
    const { api } = apiOf()

    const link = await api.create({ kind: 'artifact', targetId: ARTIFACT_ID, expiresInHours: 24 })

    expect(link).toMatchObject({
      kind: 'artifact',
      targetId: ARTIFACT_ID,
      targetName: 'build.png',
      expiresAt: '2026-01-02T00:00:00.000Z',
    })
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it("refuses another owner's artifact, which is not found rather than forbidden", async () => {
    const { api, rows } = apiOf({ artifacts: artifactsOf(OTHER_OWNER) })

    const failure = await failureOf(() => api.create({ kind: 'artifact', targetId: ARTIFACT_ID }))

    expect(failure.statusCode).toBe(404)
    expect(failure.code).toBe('SHARE_TARGET_NOT_FOUND')
    expect(rows).toHaveLength(0)
  })

  it("refuses another owner's conversation", async () => {
    const { api, rows } = apiOf()

    const failure = await failureOf(() => api.create({ kind: 'conversation', targetId: OTHER_THREAD_ID }))

    expect(failure.statusCode).toBe(403)
    expect(failure.code).toBe('SHARE_TARGET_FORBIDDEN')
    expect(rows).toHaveLength(0)
  })

  it('refuses an empty selection, a bad id and an expiry outside the bounds', async () => {
    const { api } = apiOf()

    expect((await failureOf(() => api.create({ kind: 'conversation', targetId: THREAD_ID, entryIds: [] }))).code)
      .toBe('SHARE_SELECTION_INVALID')
    expect((await failureOf(() => api.create({ kind: 'conversation', targetId: THREAD_ID, entryIds: [0] }))).code)
      .toBe('SHARE_SELECTION_INVALID')
    expect((await failureOf(() => api.create({ kind: 'artifact', targetId: 'not-a-uuid' }))).statusCode).toBe(404)
    expect((await failureOf(() => api.create({ kind: 'artifact', targetId: ARTIFACT_ID, expiresInHours: 0 }))).code)
      .toBe('SHARE_SELECTION_INVALID')
  })

  it('keeps one entry id per message when a selection repeats itself', async () => {
    const { api, rows } = apiOf()

    await api.create({ kind: 'conversation', targetId: THREAD_ID, entryIds: [3, 1, 3] })

    expect(rows[0]?.entryIds).toEqual([1, 3])
  })
})

describe('resolving a token', () => {
  it('answers a live token with only the shared target', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'conversation', targetId: THREAD_ID })

    const share = await api.resolve(link.token)

    expect(share).toEqual({
      kind: 'conversation',
      title: 'Build the thing',
      messages: ALL_MESSAGES,
      truncated: false,
    })
  })

  it('answers 404-shaped nothing for a revoked token', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'artifact', targetId: ARTIFACT_ID })
    expect(await api.revoke(link.id)).toBe(true)

    expect(await api.resolve(link.token)).toBeUndefined()
    expect(await api.artifactContent(link.token)).toBeUndefined()
  })

  it('answers nothing for an expired token, and the row is untouched by the read', async () => {
    let clock = NOW
    const { api, rows } = apiOf({ now: () => clock })
    const link = await api.create({ kind: 'artifact', targetId: ARTIFACT_ID, expiresInHours: 1 })

    expect(await api.resolve(link.token)).not.toBeUndefined()
    clock = NOW + 2 * 60 * 60 * 1000

    expect(await api.resolve(link.token)).toBeUndefined()
    expect(rows[0]?.revokedAt).toBeNull()
  })

  it('answers nothing for a token that was never minted, without touching the database', async () => {
    const { api, rows } = apiOf()

    expect(await api.resolve('not-a-token')).toBeUndefined()
    expect(rows).toHaveLength(0)
  })

  it('returns only the selected messages, so an unselected one never leaves', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'conversation', targetId: THREAD_ID, entryIds: [2] })

    const share = await api.resolve(link.token)

    expect(share).toMatchObject({ kind: 'conversation', messages: [{ id: 2, role: 'assistant', text: 'It failed.' }] })
    expect(JSON.stringify(share)).not.toContain('Look at the build')
    expect(JSON.stringify(share)).not.toContain('Green again.')
  })

  it('carries no workspace, agent or artifact id in a shared conversation', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'conversation', targetId: THREAD_ID })
    const share = await api.resolve(link.token)

    expect(Object.keys(share ?? {})).toEqual(['kind', 'title', 'messages', 'truncated'])
    expect(JSON.stringify(share)).not.toContain(THREAD_ID)
    expect(JSON.stringify(share)).not.toContain(ARTIFACT_ID)
  })
})

describe('listing and revoking', () => {
  it('lists only the links this owner made, and revoking one twice answers false', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'artifact', targetId: ARTIFACT_ID })

    expect((await api.list()).map((candidate) => candidate.id)).toEqual([link.id])
    expect(await api.revoke(link.id)).toBe(true)
    expect(await api.revoke(link.id)).toBe(false)
    expect(await api.revoke(randomUUID())).toBe(false)
  })
})
