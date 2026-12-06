import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { Harness, MemoryStorage, createRegistry } from '@earendil-works/pi-durable'
import type { FastifyInstance } from 'fastify'
import { afterAll, describe, expect, it, vi } from 'vitest'

import type { Agent } from '../agent.js'
import { chatMessages } from '../agent.js'
import { DEFAULT_AGENT_ID } from '../agents/defaults.js'
import { AuthService } from '../auth/service.js'
import { SESSION_COOKIE } from '../auth/cookie.js'
import { createBackgroundRunLog } from '../background/run-log.js'
import { loadConfig } from '../config.js'
import { silentLogger } from '../logger.js'
import { buildServer } from '../server.js'
import type { TestDatabase } from '../test/postgres/database.js'
import { openTestDatabase } from '../test/postgres/database.js'
import { AutoTitles, titleTranscript } from '../threads/auto-title.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'

/**
 * `GET /background-jobs`, over the real server, the real repositories and a real harness: two title jobs — one that
 * answered and one whose model refused — are written by the one wrapper, and the route reads them back.
 *
 * Two things here cannot be checked anywhere else: that the route the settings view calls exists behind the session hook,
 * and that what a background job stores about a conversation is not the conversation.
 *
 * `DATABASE_URL` must point at a disposable database whose user may create databases; without it this file reports
 * nothing.
 */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'
const MODEL_ID = 'faux-title-model'
const THREAD_TITLE = 'Reading the run end'
/** Text that exists only in the conversation and in the title request: none of it may appear in `background_job_runs`. */
const USER_TEXT = 'the third lighthouse keeper never writes anything down'
const ANSWER_TEXT = 'noted, nothing was written'

interface Fixture {
  readonly server: FastifyInstance
  readonly cookie: string
  readonly threadId: string
  /** The case's own database, for the one assertion that reads the table rather than the route. */
  readonly stored: () => Promise<string>
  /** One answered turn; the second one is what the failing job reads. */
  readonly answer: (text: string) => Promise<void>
  readonly close: () => Promise<void>
}

if (url === undefined) {
  describe.skip('background job routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const databases: TestDatabase[] = []

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.dispose()))
  })

  const serve = async (): Promise<Fixture> => {
    const opened = await openTestDatabase({ max: 4 })
    databases.push(opened)
    const { pool, schema } = opened.database
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: opened.url, SECRET_KEY: 'a-test-secret-key' })

    const auth = new AuthService({ pool, schema, secrets: config.secrets })
    await auth.bootstrapOwner(OWNER, PASSWORD)
    const cookie = `${SESSION_COOKIE}=${(await auth.login(OWNER, PASSWORD)).token}`
    const ownerId = await ensureLocalUser(pool, schema)
    const threads = new ThreadRepository(pool, schema)
    const runs = createBackgroundRunLog({ store: pool, schema, log: silentLogger })

    const models = createModels()
    const faux = fauxProvider({ provider: 'router', models: [{ id: MODEL_ID }] })
    models.setProvider(faux.provider)
    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry: createRegistry() }, CONTEXT)
    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: { model: { provider: 'router', modelId: MODEL_ID }, thinkingLevel: 'off', tools: [] },
      },
      CONTEXT,
    )
    const thread = await threads.create(ownerId, Number(conversation.id), {
      projectId: null,
      agentId: DEFAULT_AGENT_ID,
    })

    // The first title answers on the faux model; the second is refused, which is the failure the view must show.
    const complete = vi.fn()
      .mockResolvedValueOnce({ message: fauxAssistantMessage(THREAD_TITLE), modelId: MODEL_ID })
      .mockRejectedValueOnce(new Error('502 the provider refused the title request for /var/lib/cake/run'))
    const titles = new AutoTitles({
      threads,
      settings: { currentSettings: async () => ({ backgroundModel: [{ modelId: MODEL_ID, thinkingLevel: 'off' }] }) },
      readTranscript: async () => {
        const page = await conversation.entries({ order: 'descending' }, 200, undefined, CONTEXT)

        return titleTranscript(chatMessages(page.items.toReversed()))
      },
      complete,
      runs,
    })

    // Only what registration and this route read: the repositories here, everything else for its own suite.
    const agent = {
      auth,
      backgroundJobs: runs,
      threads,
      // `capabilityRoutes` reads the skills catalog while it registers, so it is a stub and not `undefined`.
      capabilities: {
        skills: {
          list: async () => [],
          create: async () => undefined,
          update: async () => undefined,
          archive: async () => undefined,
          remove: async () => false,
        },
      },
      triggers: { start: () => undefined, close: async () => undefined },
    } as unknown as Agent
    const server = buildServer(config, { agent })

    return {
      server,
      cookie,
      threadId: thread.id,
      stored: async () => {
        const rows = await pool.query<{ row: string }>(
          `SELECT row_to_json(runs)::text AS row FROM ${schema.tables.backgroundJobRuns} AS runs`,
        )

        return rows.rows.map((entry: { row: string }) => entry.row).join(',')
      },
      answer: async (text) => {
        faux.setResponses([fauxAssistantMessage(ANSWER_TEXT)])
        const submission = await conversation.submit({ type: 'input', content: text }, CONTEXT)
        await submission.wait(CONTEXT)
        // The run's end starts the job; closing the title queue is how the case waits for it to be written.
        titles.runFinished(thread.id)
        await titles.close()
      },
      close: async () => {
        await titles.close()
        await harness.close(CONTEXT)
        await memory.close(CONTEXT)
        await server.close()
      },
    }
  }

  describe('background job routes', () => {
    it('lists a succeeded and a failed run newest first, and refuses a request with no session', async () => {
      const ready = await serve()
      try {
        await ready.answer(USER_TEXT)

        const anonymous = await ready.server.inject({ method: 'GET', url: '/background-jobs' })
        expect(anonymous.statusCode).toBe(401)
        expect(anonymous.body).not.toContain(THREAD_TITLE)

        const succeeded = await ready.server.inject({
          method: 'GET',
          url: '/background-jobs',
          headers: { cookie: ready.cookie },
        })
        expect(succeeded.statusCode).toBe(200)
        const first = succeeded.json<{ runs: Record<string, unknown>[] }>().runs
        expect(first).toHaveLength(1)
        expect(first[0]).toMatchObject({
          kind: 'title',
          threadId: ready.threadId,
          threadTitle: THREAD_TITLE,
          modelId: MODEL_ID,
          outcome: 'succeeded',
          detail: '',
        })
        expect(Date.parse(String(first[0]?.['finishedAt']))).toBeGreaterThanOrEqual(
          Date.parse(String(first[0]?.['startedAt'])),
        )

        await ready.answer(`${USER_TEXT}, again`)

        const both = await ready.server.inject({
          method: 'GET',
          url: '/background-jobs?limit=10',
          headers: { cookie: ready.cookie },
        })
        expect(both.statusCode).toBe(200)
        const listed = both.json<{ runs: Record<string, unknown>[] }>().runs
        expect(listed.map((run) => run['outcome'])).toEqual(['failed', 'succeeded'])
        expect(listed[0]).toMatchObject({ outcome: 'failed', modelId: null })
        // The failure's paths and secrets are redacted, and the rest of the sentence survives.
        expect(String(listed[0]?.['detail'])).toContain('502 the provider refused')
        expect(String(listed[0]?.['detail'])).not.toContain('/var/lib/cake/run')

        // Nothing of the conversation is in the answer, and nothing of it is in the table either.
        expect(succeeded.body).not.toContain(USER_TEXT)
        expect(succeeded.body).not.toContain(ANSWER_TEXT)
        const rows = await ready.stored()
        expect(rows).not.toContain(USER_TEXT)
        expect(rows).not.toContain(ANSWER_TEXT)
      } finally {
        await ready.close()
      }
    }, 45_000)
  })
}
