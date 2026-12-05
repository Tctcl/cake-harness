import { Buffer } from 'node:buffer'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { FastifyInstance } from 'fastify'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Agent, ChatMessage, ToolCallView } from '../agent.js'
import { DEFAULT_AGENT_ID } from '../agents/defaults.js'
import { ArtifactRepository } from '../artifacts/artifact-repository.js'
import { createArtifactApi } from '../artifacts/api.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { buildServer } from '../server.js'
import { createShareApi } from '../sharing/api.js'
import { conversationShareSource } from '../sharing/conversation-share.js'
import type { ConversationShareSource } from '../sharing/conversation-share.js'
import { ShareLinkRepository } from '../sharing/share-link-repository.js'
import { openCakeDatabase } from '../storage/postgres/index.js'
import { ThreadRepository } from '../threads/thread-repository.js'

/**
 * Link previews through their real routes: the `index.html` the backend reads at startup, the real share service over
 * Postgres, and the page a crawler with no session would receive. Nothing about the card is faked — its values come from
 * links created the way the app creates them, and the page is the build the image ships.
 */
const url = process.env['DATABASE_URL']

/** The id the schema seeds for the single user; every thread and artifact here belongs to it. */
const OWNER_ID = '00000000-0000-4000-8000-000000000001'
const PUBLIC_URL = 'https://cake.example.test'
const HOSTILE_TITLE = `Build "v2" <script>alert('x')</script> & more`
/** Text that is in the conversation but not in the link's scope: none of it may reach the card. */
const TOOL_TEXT = 'error TS2304: cannot find name'
const SUBAGENT_TEXT = 'Looks fine to me.'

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
  result: TOOL_TEXT,
  durationMs: 1200,
  truncated: false,
  fullByteLength: 40,
  ...overrides,
})

/** The conversation every case below shares: two lines of words, a tool call and a sub agent a narrow link leaves out. */
const conversation = async (): Promise<ConversationShareSource> =>
  await conversationShareSource({
    messages: [
      message({ id: 1, role: 'user', text: 'Look at the build' }),
      message({ id: 2, role: 'assistant', text: 'It failed.' }),
    ],
    tools: [call()],
    truncated: false,
    delegations: [
      {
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
      },
    ],
    artifacts: [],
    childMessages: async () => [{ id: 9, role: 'assistant', text: SUBAGENT_TEXT }],
  })

/**
 * The page directory the backend mounts: the real `index.html` this repository ships, plus the real card image from
 * `public/`. Both are copied, so the route reads what a deployment reads rather than a stand-in.
 */
const pageOf = (): { readonly directory: string; readonly cleanup: () => void } => {
  const directory = mkdtempSync(join(tmpdir(), 'cake-share-preview-'))
  writeFileSync(
    join(directory, 'index.html'),
    readFileSync(fileURLToPath(new URL('../../../frontend/index.html', import.meta.url)), 'utf8'),
  )
  writeFileSync(
    join(directory, 'og-image.png'),
    readFileSync(fileURLToPath(new URL('../../../frontend/public/og-image.png', import.meta.url))),
  )

  return { directory, cleanup: () => rmSync(directory, { recursive: true, force: true }) }
}

interface Issued {
  readonly conversation: string
  readonly hostile: string
  readonly narrow: string
  readonly revoked: string
  readonly image: string
  readonly log: string
}

if (url === undefined) {
  describe.skip('share link previews (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  describe('share link previews', () => {
    const page = pageOf()
    const prefix = `preview${Math.random().toString(36).slice(2, 8)}_`
    let tables: string[] = []
    let database: Awaited<ReturnType<typeof openCakeDatabase>> | undefined
    let server: FastifyInstance | undefined
    let issued: Issued | undefined

    /** The tokens the suite created: created in `beforeAll`, so a case never builds its own link. */
    const tokens = (): Issued => {
      if (issued === undefined) throw new Error('the suite did not create its links')

      return issued
    }

    beforeAll(async () => {
      database = await openCakeDatabase(url, { prefix })
      tables = Object.values(database.schema.tables)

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

      const shared = await conversation()
      const build = await threads.create(
        OWNER_ID,
        201,
        { projectId: null, agentId: DEFAULT_AGENT_ID },
        'Build the thing',
      )
      const hostile = await threads.create(
        OWNER_ID,
        202,
        { projectId: null, agentId: DEFAULT_AGENT_ID },
        HOSTILE_TITLE,
      )
      const image = await stored.create(OWNER_ID, {
        projectId: null,
        conversationId: 201,
        callId: 'call-2',
        createdBy: 'agent',
        name: 'build.png',
        mimeType: 'image/png',
        bytes: new Uint8Array([137, 80, 78, 71]),
      })
      const log = await stored.create(OWNER_ID, {
        projectId: null,
        conversationId: 201,
        callId: 'call-3',
        createdBy: 'agent',
        name: 'build.log',
        mimeType: 'text/plain',
        bytes: new Uint8Array([5, 6, 7]),
      })

      const titles = new Map<string, string | null>([
        [build.id, 'Build the thing'],
        [hostile.id, HOSTILE_TITLE],
      ])
      const shares = createShareApi({
        ownerId: OWNER_ID,
        links,
        artifacts,
        threadOwner: async (id) => await threads.ownerOf(id),
        threadTitle: async (id) => titles.get(id),
        conversation: async () => shared,
      })

      const config = loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: url,
        SECRET_KEY: 'a-test-secret-key',
        PUBLIC_URL,
        FRONTEND_DIR: page.directory,
      })
      const auth = new AuthService({ pool: database.pool, schema: database.schema, secrets: config.secrets })
      // Registration reads a few of these and the routes under test read the rest; no request here needs a session.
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
      server = buildServer(config, { agent })

      const conversationLink = await shares.create({ kind: 'conversation', targetId: build.id })
      const hostileLink = await shares.create({ kind: 'conversation', targetId: hostile.id })
      // No scope at all: words only, which is what makes the tool text and the sub agent's lines a leak if they show.
      const narrowLink = await shares.create({ kind: 'conversation', targetId: build.id })
      const revokedLink = await shares.create({ kind: 'conversation', targetId: build.id })
      const imageLink = await shares.create({ kind: 'artifact', targetId: image.id })
      const logLink = await shares.create({ kind: 'artifact', targetId: log.id })
      await shares.revoke(revokedLink.id)

      issued = {
        conversation: conversationLink.token,
        hostile: hostileLink.token,
        narrow: narrowLink.token,
        revoked: revokedLink.token,
        image: imageLink.token,
        log: logLink.token,
      }
    }, 120_000)

    afterAll(async () => {
      await server?.close()
      await database?.close()
      page.cleanup()
      if (tables.length === 0) return
      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        // One statement: a drop per table takes longer than this hook's budget on a busy database.
        await client.query(`DROP TABLE IF EXISTS ${tables.join(', ')} CASCADE`)
      } finally {
        await client.end()
      }
    }, 120_000)

    /** The request a chat client's crawler makes: no cookie, no JavaScript, just the page. */
    const visit = async (path: string) => {
      if (server === undefined) throw new Error('the server was not built')

      return await server.inject({ method: 'GET', url: path, headers: { accept: 'text/html' } })
    }

    it('answers the page with the share own tags in its head', async () => {
      const token = tokens().conversation
      const response = await visit(`/s/${token}`)

      expect(response.statusCode).toBe(200)
      expect(response.headers['content-type']).toContain('text/html')
      expect(response.body).toContain('<title>Build the thing</title>')
      expect(response.body).toContain('<meta property="og:type" content="website" />')
      expect(response.body).toContain('<meta property="og:site_name" content="Cake" />')
      expect(response.body).toContain('<meta property="og:title" content="Build the thing" />')
      expect(response.body).toContain('<meta property="og:description" content="Look at the build" />')
      expect(response.body).toContain('<meta name="description" content="Look at the build" />')
      expect(response.body).toContain(`<meta property="og:url" content="${PUBLIC_URL}/s/${token}" />`)
      expect(response.body).toContain(`<meta property="og:image" content="${PUBLIC_URL}/og-image.png" />`)
      expect(response.body).toContain('<meta name="twitter:card" content="summary_large_image" />')
      // One card and one title: the site-wide defaults the page shipped with are replaced, not joined.
      expect(response.body.match(/og:title/g)).toHaveLength(1)
      expect(response.body.match(/<title>/g)).toHaveLength(1)
      expect(response.body).not.toContain('content="A self-hosted web interface for coding agents built on Pi."')
      // Still the app the bundle boots from, and the public headers the route always carried.
      expect(response.body).toContain('<div id="root"></div>')
      expect(response.body).toContain('/src/main.tsx')
      expect(response.headers['x-robots-tag']).toContain('noindex')
      expect(response.headers['content-security-policy']).toContain("img-src 'self' data:")
      expect(response.headers['referrer-policy']).toBe('no-referrer')
    })

    it('escapes a hostile title instead of letting it into the document', async () => {
      const response = await visit(`/s/${tokens().hostile}`)

      expect(response.statusCode).toBe(200)
      expect(response.body).not.toContain('<script>alert(')
      expect(response.body).toContain('&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;')
      expect(response.body).toContain('&quot;v2&quot;')
      expect(response.body).toContain('&amp; more')
    })

    it('describes only what the link shows: tool output and sub agent words never reach the card', async () => {
      const response = await visit(`/s/${tokens().narrow}`)

      expect(response.statusCode).toBe(200)
      expect(response.body).toContain('Look at the build')
      expect(response.body).not.toContain(TOOL_TEXT)
      expect(response.body).not.toContain('pnpm build')
      expect(response.body).not.toContain(SUBAGENT_TEXT)
      expect(response.body).not.toContain('worktree')

      // What a card would draw: the first line of the transcript, and no more than that.
      const description = /<meta property="og:description" content="([^"]*)"/.exec(response.body)?.[1]

      expect(description).toBe('Look at the build')
    })

    it('answers a revoked token with the same 404, and no tag in it', async () => {
      const response = await visit(`/s/${tokens().revoked}`)

      expect(response.statusCode).toBe(404)
      expect(response.body).not.toContain('og:')
      expect(response.body).not.toContain('<title>')
      expect(response.body).not.toContain('Build the thing')
      expect(response.json()).toMatchObject({ error: { code: 'SHARE_NOT_FOUND' } })
    })

    it('serves the card image without a session, and nothing about it stops a crawler', async () => {
      const response = await visit('/og-image.png')

      expect(response.statusCode).toBe(200)
      expect(response.headers['content-type']).toContain('image/png')
      // CORP `same-origin` is what a share route sets; this image is fetched by another origin, so it must not be here.
      expect(response.headers['cross-origin-resource-policy']).not.toBe('same-origin')
      // The PNG signature, so this is the real card and not an empty body.
      expect(response.rawPayload.subarray(0, 4)).toEqual(Buffer.from([137, 80, 78, 71]))
    })

    it('makes an image artifact its own card, and any other file the static one', async () => {
      const image = tokens().image
      const imagePage = await visit(`/s/${image}`)

      expect(imagePage.statusCode).toBe(200)
      expect(imagePage.body).toContain('<title>build.png</title>')
      expect(imagePage.body).toContain(
        `<meta property="og:image" content="${PUBLIC_URL}/s/${image}/content" />`,
      )
      expect(imagePage.body).toContain('An image shared with a Cake link')
      // The card URL the crawler is given answers on its own, without a session.
      expect((await visit(`/s/${image}/content`)).statusCode).toBe(200)

      const log = tokens().log
      const logPage = await visit(`/s/${log}`)

      expect(logPage.statusCode).toBe(200)
      expect(logPage.body).toContain('<title>build.log</title>')
      expect(logPage.body).toContain(`<meta property="og:image" content="${PUBLIC_URL}/og-image.png" />`)
      expect(logPage.body).toContain('A text file shared with a Cake link (3 B)')
    })
  })
}
