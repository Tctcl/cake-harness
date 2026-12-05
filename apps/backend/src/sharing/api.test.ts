import { randomUUID } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import type { ArtifactApi, ArtifactSummary } from '../artifacts/api.js'
import type { ConversationShareSource } from './conversation-share.js'
import { AppError } from '../errors.js'
import { createShareApi } from './api.js'
import type { ShareLink, ShareLinkInput, ShareLinkPatch, ShareLinkView } from './share-link-repository.js'
import { DEFAULT_SHARE_SCOPE } from './scope.js'
import { mintShareToken } from './share-token.js'
import type { SharedMessage } from './shared-message.js'

const OWNER = '00000000-0000-4000-8000-000000000001'
const OTHER_OWNER = '00000000-0000-4000-8000-000000000002'
const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
const OTHER_THREAD_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'
const ARTIFACT_ID = '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f'
const OTHER_ARTIFACT_ID = '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80'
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

/**
 * The artifact repository as the share api uses it: everything is scoped by owner and by conversation, which is exactly
 * what makes another owner's file — or another conversation's — "not found" rather than "not yours".
 */
const artifactsOf = (found: readonly ArtifactSummary[] = [artifactOf()]) => {
  const byId = new Map(found.map((artifact) => [artifact.id, artifact]))
  const contents = new Map(found.map((artifact) => [artifact.id, new Uint8Array([1, 2, 3])]))

  return {
    list: async (threadId: string) => (threadId === THREAD_ID ? [...found] : []),
    find: async (id: string) => byId.get(id),
    findInThread: async (threadId: string, id: string) => (threadId === THREAD_ID ? byId.get(id) : undefined),
    content: async (id: string) => contents.get(id),
  } satisfies Pick<ArtifactApi, 'list' | 'find' | 'findInThread' | 'content'>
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
        scope: input.scope ?? DEFAULT_SHARE_SCOPE,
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
    async update(createdBy: string, id: string, patch: ShareLinkPatch): Promise<ShareLink | undefined> {
      const index = rows.findIndex(
        (candidate) => candidate.id === id && candidate.createdBy === createdBy && candidate.revokedAt === null,
      )
      const row = rows[index]
      if (row === undefined) return undefined
      const updated: ShareLink = {
        ...row,
        scope: patch.scope ?? row.scope,
        expiresAt: patch.expiresAt === undefined ? row.expiresAt : patch.expiresAt,
      }
      rows.splice(index, 1, updated)

      return updated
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

const messages: readonly SharedMessage[] = [
  { id: 1, role: 'user' as const, text: 'Look at the build' },
  { id: 2, role: 'assistant' as const, text: 'It failed.' },
]

/** Everything one conversation could show: the api's scope is what decides which parts leave. */
const sourceOf = (overrides: Partial<ConversationShareSource> = {}): ConversationShareSource => ({
  messages,
  tools: [
    {
      entryId: 2,
      name: 'bash',
      arguments: '{"command":"pnpm build"}',
      result: 'error TS2304',
      status: 'error' as const,
      truncated: false,
    },
  ],
  subagents: [
    {
      name: 'Reviewer',
      status: 'done' as const,
      messages: [{ id: 7, role: 'assistant' as const, text: 'Looks fine to me.' }],
    },
  ],
  artifacts: [
    { id: ARTIFACT_ID, name: 'build.png', mimeType: 'image/png', size: 1024, kind: 'image' as const },
    { id: OTHER_ARTIFACT_ID, name: 'log.txt', mimeType: 'text/plain', size: 12, kind: 'text' as const },
  ],
  truncated: false,
  ...overrides,
})

const apiOf = (
  options: {
    readonly owner?: string
    readonly artifacts?: ReturnType<typeof artifactsOf>
    readonly source?: ConversationShareSource
    readonly now?: () => number
  } = {},
) => {
  const links = linksOf()
  const artifacts = options.artifacts ?? artifactsOf()
  const api = createShareApi({
    ownerId: options.owner ?? OWNER,
    links: links.stored,
    artifacts,
    threadOwner: async (id) => (id === THREAD_ID ? OWNER : id === OTHER_THREAD_ID ? OTHER_OWNER : undefined),
    threadTitle: async (id) => (id === THREAD_ID || id === OTHER_THREAD_ID ? 'Build the thing' : undefined),
    conversation: async (id) => {
      if (options.source !== undefined) return options.source
      if (id !== THREAD_ID) throw new Error('the conversation is not this suite’s')

      return sourceOf()
    },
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
    // An artifact link carries one file; the scope of a conversation means nothing here.
    expect(link.scope).toEqual(DEFAULT_SHARE_SCOPE)
  })

  it("refuses another owner's artifact, which is not found rather than forbidden", async () => {
    const { api, rows } = apiOf({ artifacts: artifactsOf([]) })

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

  it('stores the scope it was asked for, and words only when it was asked for nothing', async () => {
    const { api, rows } = apiOf()

    const bare = await api.create({ kind: 'conversation', targetId: THREAD_ID })
    const chosen = await api.create({
      kind: 'conversation',
      targetId: THREAD_ID,
      scope: { toolCalls: true, artifacts: true, excludedArtifactIds: [OTHER_ARTIFACT_ID.toUpperCase()] },
    })

    expect(bare.scope).toEqual(DEFAULT_SHARE_SCOPE)
    expect(chosen.scope).toEqual({
      toolCalls: true,
      subagents: false,
      artifacts: true,
      excludedArtifactIds: [OTHER_ARTIFACT_ID],
    })
    expect(rows[1]?.scope.toolCalls).toBe(true)
  })

  it('refuses a bad id, an expiry outside the bounds and a scope that is not booleans', async () => {
    const { api } = apiOf()

    expect((await failureOf(() => api.create({ kind: 'artifact', targetId: 'not-a-uuid' }))).statusCode).toBe(404)
    expect((await failureOf(() => api.create({ kind: 'artifact', targetId: ARTIFACT_ID, expiresInHours: 0 }))).code)
      .toBe('SHARE_SELECTION_INVALID')
    expect((await failureOf(() => api.create({
      kind: 'conversation',
      targetId: THREAD_ID,
      scope: { toolCalls: 'yes' },
    }))).code).toBe('SHARE_SELECTION_INVALID')
    expect((await failureOf(() => api.create({
      kind: 'conversation',
      targetId: THREAD_ID,
      scope: { artifacts: true, excludedArtifactIds: ['not-an-id'] },
    }))).code).toBe('SHARE_SELECTION_INVALID')
  })
})

describe('resolving a token', () => {
  it('answers a link created without a scope with the words and nothing else', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'conversation', targetId: THREAD_ID })

    const share = await api.resolve(link.token)

    expect(share).toEqual({ kind: 'conversation', title: 'Build the thing', messages, truncated: false })
    // The keys that are absent are the parts this link does not carry, not a hidden field on the page.
    expect(Object.keys(share ?? {})).toEqual(['kind', 'title', 'messages', 'truncated'])
    expect(JSON.stringify(share)).not.toContain(THREAD_ID)
    expect(JSON.stringify(share)).not.toContain(ARTIFACT_ID)
  })

  it('carries tool calls only when the scope says so', async () => {
    const { api } = apiOf()
    const without = await api.create({ kind: 'conversation', targetId: THREAD_ID, scope: { toolCalls: false } })
    const withTools = await api.create({ kind: 'conversation', targetId: THREAD_ID, scope: { toolCalls: true } })

    const quiet = await api.resolve(without.token)
    const loud = await api.resolve(withTools.token)

    expect(quiet).not.toHaveProperty('tools')
    expect(JSON.stringify(quiet)).not.toContain('pnpm build')
    expect(loud).toMatchObject({
      tools: [{ entryId: 2, name: 'bash', status: 'error', result: 'error TS2304' }],
    })
  })

  it('carries sub agents only when the scope says so', async () => {
    const { api } = apiOf()
    const without = await api.create({ kind: 'conversation', targetId: THREAD_ID })
    const withAgents = await api.create({ kind: 'conversation', targetId: THREAD_ID, scope: { subagents: true } })

    expect(await api.resolve(without.token)).not.toHaveProperty('subagents')
    expect(await api.resolve(withAgents.token)).toMatchObject({
      subagents: [{ name: 'Reviewer', status: 'done', messages: [{ text: 'Looks fine to me.' }] }],
    })
  })

  it('carries the files it may show, and leaves out the ones it was told to', async () => {
    const { api } = apiOf()
    const link = await api.create({
      kind: 'conversation',
      targetId: THREAD_ID,
      scope: { artifacts: true, excludedArtifactIds: [OTHER_ARTIFACT_ID] },
    })

    const share = await api.resolve(link.token)

    expect(share).toMatchObject({ artifacts: [{ id: ARTIFACT_ID, name: 'build.png', size: 1024 }] })
    expect(JSON.stringify(share)).not.toContain(OTHER_ARTIFACT_ID)
  })

  it('serves the bytes of an included file and refuses one the link left out', async () => {
    const { api } = apiOf()
    const link = await api.create({
      kind: 'conversation',
      targetId: THREAD_ID,
      scope: { artifacts: true, excludedArtifactIds: [OTHER_ARTIFACT_ID] },
    })

    expect(await api.artifactContent(link.token, ARTIFACT_ID)).toEqual(new Uint8Array([1, 2, 3]))
    expect(await api.artifactContent(link.token, OTHER_ARTIFACT_ID)).toBeUndefined()
  })

  it('refuses every file when the scope carries none, and a file of another conversation', async () => {
    const { api } = apiOf()
    const wordsOnly = await api.create({ kind: 'conversation', targetId: THREAD_ID })
    const withFiles = await api.create({ kind: 'conversation', targetId: THREAD_ID, scope: { artifacts: true } })

    expect(await api.artifactContent(wordsOnly.token, ARTIFACT_ID)).toBeUndefined()
    // The artifact exists and belongs to this owner, but not to the conversation the token names.
    expect(await api.artifactContent(withFiles.token, ARTIFACT_ID)).toEqual(new Uint8Array([1, 2, 3]))
    expect(await api.artifactContent(withFiles.token, randomUUID())).toBeUndefined()
  })

  it('answers nothing for a revoked token, an expired one and one that was never minted', async () => {
    let clock = NOW
    const { api, rows } = apiOf({ now: () => clock })
    const revoked = await api.create({ kind: 'artifact', targetId: ARTIFACT_ID })
    const expiring = await api.create({ kind: 'conversation', targetId: THREAD_ID, expiresInHours: 1 })
    expect(await api.revoke(revoked.id)).toBe(true)

    expect(await api.resolve(revoked.token)).toBeUndefined()
    expect(await api.artifactContent(revoked.token)).toBeUndefined()
    expect(await api.artifactContent(revoked.token, ARTIFACT_ID)).toBeUndefined()
    expect(await api.resolve('not-a-token')).toBeUndefined()
    clock = NOW + 2 * 60 * 60 * 1000
    expect(await api.resolve(expiring.token)).toBeUndefined()
    expect(rows[1]?.revokedAt).toBeNull()
  })

  it('keeps an artifact share to the artifact, and its bytes to the token', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'artifact', targetId: ARTIFACT_ID })

    expect(await api.resolve(link.token)).toEqual({
      kind: 'artifact',
      name: 'build.png',
      mimeType: 'image/png',
      size: 1024,
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    expect(await api.artifactContent(link.token)).toEqual(new Uint8Array([1, 2, 3]))
    // A second id in the path is not a URL of an artifact share.
    expect(await api.artifactContent(link.token, ARTIFACT_ID)).toBeUndefined()
  })
})

describe('editing a link', () => {
  it('changes the scope and the expiry, and answers the row it changed', async () => {
    const { api, rows } = apiOf()
    const link = await api.create({ kind: 'conversation', targetId: THREAD_ID })

    const widened = await api.edit(link.id, { scope: { toolCalls: true, subagents: true }, expiresInHours: 24 })

    expect(widened).toMatchObject({
      id: link.id,
      scope: { toolCalls: true, subagents: true, artifacts: false, excludedArtifactIds: [] },
      expiresAt: '2026-01-02T00:00:00.000Z',
      targetName: 'Build the thing',
    })
    expect(rows[0]?.scope.subagents).toBe(true)
    expect(await api.resolve(link.token)).toMatchObject({
      tools: [{ name: 'bash' }],
      subagents: [{ name: 'Reviewer', status: 'done', messages: [{ id: 7, role: 'assistant', text: 'Looks fine to me.' }] }],
    })
  })

  it('narrows a link again, and clears an expiry with null', async () => {
    const { api } = apiOf()
    const link = await api.create({
      kind: 'conversation',
      targetId: THREAD_ID,
      scope: { toolCalls: true },
      expiresInHours: 24,
    })

    const narrowed = await api.edit(link.id, { scope: {}, expiresInHours: null })

    expect(narrowed).toMatchObject({ scope: DEFAULT_SHARE_SCOPE, expiresAt: null })
    expect(await api.resolve(link.token)).not.toHaveProperty('tools')
  })

  it('answers nothing for an unknown id, a bad id and a revoked link', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'conversation', targetId: THREAD_ID })
    await api.revoke(link.id)

    expect(await api.edit(link.id, { scope: { toolCalls: true } })).toBeUndefined()
    expect(await api.edit(randomUUID(), { scope: { toolCalls: true } })).toBeUndefined()
    expect(await api.edit('not-a-uuid', { scope: { toolCalls: true } })).toBeUndefined()
  })

  it('refuses a scope it cannot store', async () => {
    const { api } = apiOf()
    const link = await api.create({ kind: 'conversation', targetId: THREAD_ID })

    const failure = await failureOf(() => api.edit(link.id, { scope: { subagents: 3 } }))

    expect(failure.code).toBe('SHARE_SELECTION_INVALID')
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
    expect(await api.revoke('not-a-uuid')).toBe(false)
  })
})
