import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import { DEFAULT_AGENT_ID, DEFAULT_WORKSPACE_ID } from '../workspaces/defaults.js'
import { ShareLinkRepository } from './share-link-repository.js'
import { isShareToken } from './share-token.js'

/** Live-server suite like its neighbours: every case gets its own table prefix. */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('ShareLinkRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  interface Repos {
    readonly links: ShareLinkRepository
    readonly threads: ThreadRepository
    readonly ownerId: string
  }

  const withLinks = async (use: (repos: Repos) => Promise<void>): Promise<void> => {
    const prefix = `g${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, database.schema)
      await use({
        links: new ShareLinkRepository(database.pool, database.schema),
        threads: new ThreadRepository(database.pool, database.schema),
        ownerId,
      })
    } finally {
      await database.close()
    }
  }

  /** A conversation to share: the row a token points at, without a durable log behind it. */
  const threadOf = async (threads: ThreadRepository, ownerId: string, conversationId: number) =>
    await threads.create(
      ownerId,
      conversationId,
      { workspaceId: DEFAULT_WORKSPACE_ID, agentId: DEFAULT_AGENT_ID },
      'Build the thing',
    )

  describe('ShareLinkRepository', () => {
    it('mints a token, stores the whole conversation when nothing is selected, and finds it by token', async () => {
      await withLinks(async ({ links, threads, ownerId }) => {
        const thread = await threadOf(threads, ownerId, 11)
        const stored = await links.create(ownerId, {
          kind: 'conversation',
          targetId: thread.id,
          expiresAt: null,
        })

        expect(isShareToken(stored.token)).toBe(true)
        expect(stored).toMatchObject({ kind: 'conversation', targetId: thread.id, entryIds: null, revokedAt: null })
        expect(await links.findByToken(stored.token)).toEqual(stored)
        expect(await links.findByToken('A'.repeat(43))).toBeUndefined()
      })
    })

    it('keeps an explicit selection in order, and an expiry as the instant it was given', async () => {
      await withLinks(async ({ links, threads, ownerId }) => {
        const thread = await threadOf(threads, ownerId, 12)
        const expiresAt = new Date('2027-01-01T00:00:00.000Z')
        const stored = await links.create(ownerId, {
          kind: 'conversation',
          targetId: thread.id,
          entryIds: [3, 7, 9],
          expiresAt,
        })

        expect(stored.entryIds).toEqual([3, 7, 9])
        expect(stored.expiresAt?.toISOString()).toBe(expiresAt.toISOString())
      })
    })

    it('lists the target name for both kinds, and only the links of their creator', async () => {
      await withLinks(async ({ links, threads, ownerId }) => {
        const artifactId = '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f'
        await links.create(ownerId, { kind: 'artifact', targetId: artifactId, expiresAt: null })
        const thread = await threadOf(threads, ownerId, 13)
        await links.create(ownerId, { kind: 'conversation', targetId: thread.id, expiresAt: null })

        const listed = await links.list(ownerId)

        expect(listed).toHaveLength(2)
        // A deleted target answers `null` rather than inventing a name: the artifact row above deliberately does not exist.
        expect(listed.map((one) => one.targetName).toSorted()).toEqual(['Build the thing', null].toSorted())
        expect(await links.list('00000000-0000-4000-8000-0000000000ff')).toEqual([])
      })
    })

    it('revokes once, keeps the row, and refuses another owner', async () => {
      await withLinks(async ({ links, threads, ownerId }) => {
        const thread = await threadOf(threads, ownerId, 14)
        const stored = await links.create(ownerId, { kind: 'conversation', targetId: thread.id, expiresAt: null })

        expect(await links.revoke('00000000-0000-4000-8000-0000000000ff', stored.id)).toBe(false)
        expect(await links.revoke(ownerId, stored.id)).toBe(true)
        expect(await links.revoke(ownerId, stored.id)).toBe(false)

        const revoked = await links.findByToken(stored.token)
        expect(revoked?.revokedAt).not.toBeNull()
      })
    })

    it('answers the owner of a thread, and nothing for an id that is not one', async () => {
      await withLinks(async ({ threads, ownerId }) => {
        const thread = await threadOf(threads, ownerId, 15)

        expect(await threads.ownerOf(thread.id)).toBe(ownerId)
        expect(await threads.ownerOf('2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f')).toBeUndefined()
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created.toReversed()) {
        await client.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
      }
    } finally {
      await client.end()
    }
  })
}
