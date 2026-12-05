import { describe, expect, it } from 'vitest'

import { openTestDatabase } from '../test/postgres/database.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { MAX_ARTIFACT_BYTES } from './artifact-kind.js'
import { ArtifactRepository } from './artifact-repository.js'

/**
 * Live-server suite like its neighbours: `DATABASE_URL` names a disposable database, and every case gets one of its own,
 * copied from the run's migrated template.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('ArtifactRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const withArtifacts = async (
    use: (artifacts: ArtifactRepository, ownerId: string) => Promise<void>,
  ): Promise<void> => {
    const opened = await openTestDatabase()
    try {
      const ownerId = await ensureLocalUser(opened.database.pool, opened.database.schema)
      await use(new ArtifactRepository(opened.database.pool, opened.database.schema), ownerId)
    } finally {
      await opened.dispose()
    }
  }

  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

  describe('ArtifactRepository', () => {
    it('stores the metadata and the bytes together, and reads them back by owner', async () => {
      await withArtifacts(async (artifacts, ownerId) => {
        const stored = await artifacts.create(ownerId, {
          projectId: null,
          conversationId: 7,
          callId: 'call-1',
          createdBy: 'agent',
          name: 'build.log',
          mimeType: 'text/plain',
          bytes: bytes('compiled 12 files'),
        })

        expect(stored).toMatchObject({
          name: 'build.log',
          size: 17,
          kind: 'text',
          conversationId: 7,
          callId: 'call-1',
          // sha256 of the exact bytes, so the same file sent twice is recognisably the same file.
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        })
        expect(await artifacts.find(ownerId, stored.id)).toEqual(stored)
        expect(new TextDecoder().decode(await artifacts.content(ownerId, stored.id))).toBe('compiled 12 files')
      })
    })

    it("does not answer another owner's artifact, by any read", async () => {
      await withArtifacts(async (artifacts, ownerId) => {
        const stored = await artifacts.create(ownerId, {
          projectId: null,
          conversationId: 7,
          createdBy: 'agent',
          name: 'secret.txt',
          mimeType: 'text/plain',
          bytes: bytes('hunter2'),
        })
        const stranger = '00000000-0000-4000-8000-0000000000ff'

        expect(await artifacts.find(stranger, stored.id)).toBeUndefined()
        expect(await artifacts.content(stranger, stored.id)).toBeUndefined()
        expect(await artifacts.listForConversation(stranger, 7)).toEqual([])
      })
    })

    it('lists one conversation oldest first, and nothing of another', async () => {
      await withArtifacts(async (artifacts, ownerId) => {
        for (const [name, conversationId] of [['a.txt', 7], ['b.txt', 7], ['c.txt', 8]] as const) {
          await artifacts.create(ownerId, {
            projectId: null,
            conversationId,
            createdBy: 'agent',
            name,
            mimeType: 'text/plain',
            bytes: bytes(name),
          })
        }

        expect((await artifacts.listForConversation(ownerId, 7)).map((one) => one.name)).toEqual(['a.txt', 'b.txt'])
        expect((await artifacts.listForConversation(ownerId, 8)).map((one) => one.name)).toEqual(['c.txt'])
      })
    })

    it('takes a blob at the cap', async () => {
      await withArtifacts(async (artifacts, ownerId) => {
        const stored = await artifacts.create(ownerId, {
          projectId: null,
          conversationId: 9,
          createdBy: 'user',
          name: 'at-the-cap.bin',
          mimeType: 'application/octet-stream',
          bytes: new Uint8Array(MAX_ARTIFACT_BYTES),
        })

        expect(stored.size).toBe(MAX_ARTIFACT_BYTES)
        expect(await artifacts.content(ownerId, stored.id)).toHaveLength(MAX_ARTIFACT_BYTES)
      })
    })
  })
}
