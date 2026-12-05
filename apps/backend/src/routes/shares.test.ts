import { Buffer } from 'node:buffer'

import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent, ChatMessage, ToolCallView } from '../agent.js'
import { DEFAULT_AGENT_ID } from '../agents/defaults.js'
import { createArtifactApi } from '../artifacts/api.js'
import { ArtifactRepository } from '../artifacts/artifact-repository.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { SANDBOXED_FILE_CONTENT_SECURITY_POLICY } from '../files/served-file.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'
import { buildServer } from '../server.js'
import { createShareApi } from '../sharing/api.js'
import { conversationShareSource } from '../sharing/conversation-share.js'
import { ShareLinkRepository } from '../sharing/share-link-repository.js'
import { openCakeDatabase } from '../storage/postgres/index.js'
import { ThreadRepository } from '../threads/thread-repository.js'

/**
 * Share links through their real routes: the repository is Postgres, the scope is stored and read back, and the public
 * routes answer without a session. `conversation` is the one thing faked — a transcript is the harness's, and the
 * reduction it feeds is `conversationShareSource`, which runs for real on the fixtures below.
 */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'
const ARTIFACT_NAME = 'build.png'
/** The id the schema seeds for the single user; every thread and artifact here belongs to it. */
const OWNER_ID = '00000000-0000-4000-8000-000000000001'

const message = (overrides: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>): ChatMessage => ({
  text: '',
  blocks: [],
  stopReason: null,
  errorMessage: null,
  reason: null,
  ...overrides,
})

const call = (overrides: Partial<ToolCallView> = {}): ToolCallView => ({
  id: 'call-1',
  entryId: 2,
  name: 'bash',
  arguments: '{"command":"pnpm build"}',
  status: 'error',
  result: 'error TS2304: cannot find name',
  durationMs: 1200,
  truncated: false,
  fullByteLength: 40,
  ...overrides,
})

const delegationOf = (overrides: Partial<DelegationRecord> = {}): DelegationRecord => ({
  id: '6e5f4a3b-2c1d-4e5f-8a9b-0c1d2e3f4a5b',
  parentThreadId: '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
  parentConversationId: 1,
  parentTaskId: 1,
  parentCallId: 'call-1',
  subagentId: '7f6a5b4c-3d2e-4f60-9b1c-2d3e4f5a6b7c',
  subagentName: 'Reviewer',
  childConversationId: 2,
  status: 'done',
  worktreePath: '/home/dev/workspace/.cake/subagents/one',
  worktreeBranch: 'cake/reviewer',
  resultSummary: 'nothing to report',
  todoItemId: null,
  startedAt: new Date('2026-01-01T00:00:00.000Z'),
  finishedAt: new Date('2026-01-01T00:01:00.000Z'),
  ...overrides,
})

if (url === undefined) {
  describe.skip('share routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const created: string[] = []
  let caseIndex = 0

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      // One statement: a drop per table took longer than the hook's budget on a busy database.
      await client.query(`DROP TABLE IF EXISTS ${created.join(', ')} CASCADE`)
    } finally {
      await client.end()
    }
    // Eight cases, each with its own full schema (~150 tables): one drop outlasts the default 10 s hook budget.
  }, 60_000)

  const serve = async () => {
    const prefix = `share${Math.random().toString(36).slice(2, 8)}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(database.schema.tables))

    const threads = new ThreadRepository(database.pool, database.schema)
    const stored = new ArtifactRepository(database.pool, database.schema)
    const artifacts = createArtifactApi({
      ownerId: OWNER_ID,
      artifacts: stored,
      thread: async (id) => {
        const thread = await threads.find(id)

        return thread === undefined
          ? undefined
          : { id: thread.id, projectId: thread.projectId, conversationId: thread.durableConversationId }
      },
      // Artifacts are filed by the tool in production; this suite writes the rows the read path needs.
      threadOfConversation: async () => undefined,
    })
    const links = new ShareLinkRepository(database.pool, database.schema)
    const thread = await threads.create(
      OWNER_ID,
      101,
      { projectId: null, agentId: DEFAULT_AGENT_ID },
      'Build the thing',
    )
    const elsewhere = await threads.create(
      OWNER_ID,
      102,
      { projectId: null, agentId: DEFAULT_AGENT_ID },
      'Another conversation',
    )
    const artifact = await stored.create(OWNER_ID, {
      projectId: null,
      conversationId: 101,
      callId: 'call-1',
      createdBy: 'agent',
      name: ARTIFACT_NAME,
      mimeType: 'image/png',
      bytes: new Uint8Array([1, 2, 3, 4]),
    })
    const log = await stored.create(OWNER_ID, {
      projectId: null,
      conversationId: 101,
      callId: 'call-2',
      createdBy: 'agent',
      name: 'build.log',
      mimeType: 'text/plain',
      bytes: new Uint8Array([5, 6, 7]),
    })
    const stranger = await stored.create(OWNER_ID, {
      projectId: null,
      conversationId: 102,
      callId: 'call-3',
      createdBy: 'agent',
      name: 'other.txt',
      mimeType: 'text/plain',
      bytes: new Uint8Array([9]),
    })

    const shares = createShareApi({
      ownerId: OWNER_ID,
      links,
      artifacts,
      threadOwner: async (id) => await threads.ownerOf(id),
      threadTitle: async (id) => (await threads.find(id))?.title,
      conversation: async (threadId) =>
        await conversationShareSource({
          messages: [
            message({ id: 1, role: 'user', text: 'Look at the build' }),
            message({ id: 2, role: 'assistant', text: 'It failed.' }),
          ],
          tools: [call()],
          truncated: false,
          delegations: [delegationOf()],
          artifacts: await artifacts.list(threadId),
          childMessages: async () => [{ id: 9, role: 'assistant', text: 'Looks fine to me.' }],
        }),
    })

    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: url, SECRET_KEY: 'a-test-secret-key' })
    const auth = new AuthService({ pool: database.pool, schema: database.schema, secrets: config.secrets })
    // Registration reads a few of these and the routes under test read the rest; nothing else answers a request here.
    const agent = {
      auth,
      shares,
      artifacts,
      capabilities: { skills: {} },
      providers: { logins: async () => [], models: async () => [] },
      watch: async () => {
        throw new Error('no stream is opened by this suite')
      },
    } as unknown as Agent
    const raw = buildServer(config, { agent })
    await auth.bootstrapOwner(OWNER, PASSWORD)
    const signedIn = await raw.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: OWNER, password: PASSWORD },
    })
    const cookie = String(signedIn.headers['set-cookie'] ?? '').split(';')[0]
    if (cookie === undefined || cookie === '') throw new Error(`the owner could not sign in: ${signedIn.statusCode}`)

    const close = async (): Promise<void> => {
      await raw.close()
      await database.close()
    }

    return {
      cookie,
      close,
      thread,
      elsewhere,
      artifact,
      log,
      stranger,
      /** A signed-in request, the way the browser makes it. */
      post: async (path: string, payload: unknown) =>
        await raw.inject({
          method: 'POST',
          url: path,
          payload: payload as never,
          headers: { cookie },
        }),
      patch: async (path: string, payload: unknown) =>
        await raw.inject({
          method: 'PATCH',
          url: path,
          payload: payload as never,
          headers: { cookie },
        }),
      get: async (path: string) => await raw.inject({ method: 'GET', url: path, headers: { cookie } }),
      delete: async (path: string) =>
        await raw.inject({ method: 'DELETE', url: path, headers: { cookie } }),
      /** The same request a visitor with no account makes. */
      publicly: async (path: string) => await raw.inject({ method: 'GET', url: path }),
    }
  }

  describe('share routes', () => {
    it('creates a conversation link with its scope and lists it for its owner', async () => {
      const fixture = await serve()
      try {
        const createdLink = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: fixture.thread.id,
          scope: { toolCalls: true, subagents: true, artifacts: true, excludedArtifactIds: [fixture.log.id] },
          expiresInHours: 24,
        })

        expect(createdLink.statusCode).toBe(201)
        const link = createdLink.json<{ id: string; token: string; scope: Record<string, unknown> }>()
        expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
        expect(link.scope).toEqual({
          toolCalls: true,
          subagents: true,
          artifacts: true,
          excludedArtifactIds: [fixture.log.id],
        })

        const listed = await fixture.get('/shares')
        expect(listed.statusCode).toBe(200)
        expect(listed.json()).toMatchObject({
          links: [{ id: link.id, kind: 'conversation', targetName: 'Build the thing' }],
        })

        // A link is the owner's own act: without a session there is nothing to create it with.
        const signedOut = await fixture.publicly('/shares')
        expect(signedOut.statusCode).toBe(401)
      } finally {
        await fixture.close()
      }
    })

    it('shows exactly the scope it was given: messages always, tool calls and sub agents when chosen', async () => {
      const fixture = await serve()
      try {
        const wide = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: fixture.thread.id,
          scope: { toolCalls: true, subagents: true },
        })
        const token = wide.json<{ token: string }>().token

        const response = await fixture.publicly(`/s/${token}/data`)

        expect(response.statusCode).toBe(200)
        expect(response.json()).toEqual({
          kind: 'conversation',
          title: 'Build the thing',
          messages: [
            { id: 1, role: 'user', text: 'Look at the build' },
            { id: 2, role: 'assistant', text: 'It failed.' },
          ],
          tools: [
            {
              entryId: 2,
              name: 'bash',
              arguments: '{"command":"pnpm build"}',
              result: 'error TS2304: cannot find name',
              status: 'error',
              truncated: false,
            },
          ],
          subagents: [
            { name: 'Reviewer', status: 'done', messages: [{ id: 9, role: 'assistant', text: 'Looks fine to me.' }] },
          ],
          truncated: false,
        })
        // The workspace the sub agent ran in, and every id of the conversation, stay on the signed-in side.
        expect(response.body).not.toContain('worktree')
        expect(response.body).not.toContain(fixture.thread.id)
        expect(response.headers['x-robots-tag']).toContain('noindex')
      } finally {
        await fixture.close()
      }
    })

    it('carries the words and nothing else when no scope was chosen', async () => {
      const fixture = await serve()
      try {
        const plain = await fixture.post('/shares', { kind: 'conversation', targetId: fixture.thread.id })
        const token = plain.json<{ token: string }>().token

        const response = await fixture.publicly(`/s/${token}/data`)
        const body = response.json<Record<string, unknown>>()

        expect(response.statusCode).toBe(200)
        expect(Object.keys(body).toSorted()).toEqual(['kind', 'messages', 'title', 'truncated'])
        expect(response.body).not.toContain('pnpm build')
        expect(response.body).not.toContain('Looks fine to me.')
        expect(response.body).not.toContain(fixture.artifact.id)
        // No file is in the scope, so its content route is not a URL of this share.
        expect((await fixture.publicly(`/s/${token}/artifacts/${fixture.artifact.id}/content`)).statusCode).toBe(404)
      } finally {
        await fixture.close()
      }
    })

    it('serves the bytes of an included file and 404s the one the link left out', async () => {
      const fixture = await serve()
      try {
        const share = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: fixture.thread.id,
          scope: { artifacts: true, excludedArtifactIds: [fixture.log.id] },
        })
        const token = share.json<{ token: string }>().token

        const data = await fixture.publicly(`/s/${token}/data`)
        expect(data.json()).toMatchObject({
          artifacts: [{ id: fixture.artifact.id, name: ARTIFACT_NAME, mimeType: 'image/png', size: 4 }],
        })

        const included = await fixture.publicly(`/s/${token}/artifacts/${fixture.artifact.id}/content`)
        expect(included.statusCode).toBe(200)
        expect(included.headers['content-type']).toBe('image/png')
        expect(Buffer.from(included.rawPayload)).toEqual(Buffer.from([1, 2, 3, 4]))

        expect((await fixture.publicly(`/s/${token}/artifacts/${fixture.log.id}/content`)).statusCode).toBe(404)
        // A file of another conversation is not this conversation's, even though the link carries files.
        expect((await fixture.publicly(`/s/${token}/artifacts/${fixture.stranger.id}/content`)).statusCode).toBe(404)
        expect((await fixture.publicly(`/s/${token}/artifacts/not-a-uuid/content`)).statusCode).toBe(404)
      } finally {
        await fixture.close()
      }
    })

    it('edits the scope of a live link, and refuses a body that changes nothing', async () => {
      const fixture = await serve()
      try {
        const share = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: fixture.thread.id,
          scope: { toolCalls: true },
        })
        const link = share.json<{ id: string; token: string }>()

        const edited = await fixture.patch(`/shares/${link.id}`, { scope: { subagents: true }, expiresInHours: 24 })
        expect(edited.statusCode).toBe(200)
        expect(edited.json()).toMatchObject({
          scope: { toolCalls: false, subagents: true, artifacts: false, excludedArtifactIds: [] },
        })

        // The token somebody already holds keeps working, now showing the narrower scope.
        const data = await fixture.publicly(`/s/${link.token}/data`)
        expect(data.json()).not.toHaveProperty('tools')
        expect(data.json()).toMatchObject({ subagents: [{ name: 'Reviewer' }] })

        expect((await fixture.patch(`/shares/${link.id}`, {})).statusCode).toBe(400)
        expect((await fixture.patch('/shares/00000000-0000-4000-8000-0000000000ff', { scope: {} })).statusCode)
          .toBe(404)
      } finally {
        await fixture.close()
      }
    })

    it('revokes a link, after which the page and the bytes are both gone', async () => {
      const fixture = await serve()
      try {
        const share = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: fixture.thread.id,
          scope: { artifacts: true },
        })
        const link = share.json<{ id: string; token: string }>()
        expect((await fixture.publicly(`/s/${link.token}/data`)).statusCode).toBe(200)

        expect((await fixture.delete(`/shares/${link.id}`)).statusCode).toBe(204)

        expect((await fixture.publicly(`/s/${link.token}/data`)).statusCode).toBe(404)
        expect((await fixture.publicly(`/s/${link.token}/artifacts/${fixture.artifact.id}/content`)).statusCode)
          .toBe(404)
        expect((await fixture.patch(`/shares/${link.id}`, { scope: {} })).statusCode).toBe(404)
        expect((await fixture.delete(`/shares/${link.id}`)).statusCode).toBe(404)
      } finally {
        await fixture.close()
      }
    })

    it('still serves an artifact share under its own token, and refuses a second id in its path', async () => {
      const fixture = await serve()
      try {
        const share = await fixture.post('/shares', { kind: 'artifact', targetId: fixture.artifact.id })
        const token = share.json<{ token: string }>().token

        const data = await fixture.publicly(`/s/${token}/data`)
        expect(data.json()).toMatchObject({ kind: 'artifact', name: ARTIFACT_NAME, size: 4 })
        expect(data.body).not.toContain(fixture.artifact.id)

        const content = await fixture.publicly(`/s/${token}/content`)
        expect(content.statusCode).toBe(200)
        expect(Buffer.from(content.rawPayload)).toEqual(Buffer.from([1, 2, 3, 4]))

        expect((await fixture.publicly(`/s/${token}/artifacts/${fixture.artifact.id}/content`)).statusCode).toBe(404)
      } finally {
        await fixture.close()
      }
    })

    it('refuses a conversation that is not there and a scope that is not booleans, and keeps each link to its own', async () => {
      const fixture = await serve()
      try {
        const missing = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: '00000000-0000-4000-8000-0000000000ff',
        })
        expect(missing.statusCode).toBe(404)

        const wrong = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: fixture.thread.id,
          scope: { toolCalls: 'yes' },
        })
        // The body schema is the first gate: a scope that is not booleans never reaches the service.
        expect(wrong.statusCode).toBe(400)
        expect(wrong.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })

        const missingElsewhere = await fixture.post('/shares', {
          kind: 'conversation',
          targetId: fixture.elsewhere.id,
        })
        // The other conversation is the same owner's, so it is shareable; the point here is that each link names its own.
        expect(missingElsewhere.statusCode).toBe(201)
        const token = missingElsewhere.json<{ token: string }>().token
        const data = await fixture.publicly(`/s/${token}/data`)
        expect(data.json()).toMatchObject({ title: 'Another conversation' })
        expect(data.body).not.toContain('Build the thing')
      } finally {
        await fixture.close()
      }
    })

    it('serves the owner’s own artifact bytes sandboxed, so a file cannot act as the app', async () => {
      const fixture = await serve()
      try {
        const image = await fixture.get(`/artifacts/${fixture.artifact.id}/content`)

        expect(image.statusCode).toBe(200)
        expect(image.headers['content-type']).toBe('image/png')
        expect(image.headers['content-disposition']).toContain('inline; filename="build.png"')
        expect(image.headers['content-security-policy']).toBe(SANDBOXED_FILE_CONTENT_SECURITY_POLICY)
        expect(image.headers['content-security-policy']).not.toContain('script-src')
        expect(Buffer.from(image.rawPayload)).toEqual(Buffer.from([1, 2, 3, 4]))

        // The same route answers a text file: the policy is the route's, not the type's.
        const log = await fixture.get(`/artifacts/${fixture.log.id}/content`)
        expect(log.headers['content-type']).toBe('text/plain')
        expect(log.headers['content-security-policy']).toBe(SANDBOXED_FILE_CONTENT_SECURITY_POLICY)
      } finally {
        await fixture.close()
      }
    })
  })
}
