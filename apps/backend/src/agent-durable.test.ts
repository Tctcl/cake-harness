import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { Harness, createRegistry } from '@earendil-works/pi-durable'
import type { ConversationId } from '@earendil-works/pi-durable'
import { postgresStorage } from 'chord-postgres/pi-durable'
import { describe, expect, it } from 'vitest'

import { chatMessages, createAgent } from './agent.js'
import { loadConfig } from './config.js'
import { AccountRepository, cachedCatalogOf } from './providers/accounts.js'
import { openTestDatabase } from './test/postgres/database.js'
import { LOCAL_USER_ID } from './threads/local-user.js'

/**
 * Cake's durable side end to end, on a real server: `createAgent` wires `chord-postgres` in, and the transcript Cake
 * reads is pi-durable's own, in the `cake_durable` Postgres schema.
 *
 * `DATABASE_URL` must point at a disposable database whose user may create databases: `createAgent` writes to the
 * database's default schema, so the case that boots it gets a database of its own — the same copy of the run's migrated
 * template every other case gets. Without the variable the file reports nothing.
 */
const url = process.env['DATABASE_URL']

/** What `createAgent` names the log's schema; its own constant, repeated here to assert the placement. */
const DURABLE_SCHEMA = 'cake_durable'

if (url === undefined) {
  describe.skip('durable on chord-postgres (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  describe('durable on chord-postgres', () => {
    it('boots createAgent, files a thread and reads its transcript back from the log', async () => {
      const opened = await openTestDatabase()
      const config = loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: opened.url,
        SECRET_KEY: 'a-test-secret-key',
        // No update check: it would reach GitHub from a test.
        UPDATE_CHECK_INTERVAL_MS: '0',
      })
      // createAgent mints no account of its own, and a thread cannot resolve its run settings without one.
      const { database } = opened
      const accounts = new AccountRepository(database.pool, database.schema, config.secrets)
      await accounts.create(LOCAL_USER_ID, {
        provider: 'opencode-go',
        label: 'chord-postgres',
        authMethod: 'api-key',
        billing: 'subscription',
        config: {},
        secret: 'sk-not-a-real-key',
        models: cachedCatalogOf('opencode-go', {}),
      })
      const agent = await createAgent(config)
      try {
        const thread = await agent.createThread({ title: 'on chord-postgres' })
        expect(thread.durableConversationId).toBeGreaterThan(0)
        await expect(agent.thread(thread.id)).resolves.toMatchObject({ title: 'on chord-postgres' })

        // A fresh thread is an empty conversation read back through the public API, not through a table of Cake's.
        await expect(agent.messages(thread.id, { limit: 20 })).resolves.toEqual({
          messages: [],
          nextCursor: null,
        })

        // It is in the log's schema, under the owner prefix chord-postgres was given...
        const placed = await database.pool.query<{ present: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS present',
          [`${DURABLE_SCHEMA}."cake:conversations"`],
        )
        expect(placed.rows[0]?.present).toBe(true)
        const stored = await database.pool.query<{ count: string }>(
          `SELECT count(*) AS count FROM "${DURABLE_SCHEMA}"."cake:conversations" WHERE id = $1`,
          [thread.durableConversationId],
        )
        expect(Number(stored.rows[0]?.count)).toBe(1)

        // ...and the log left no table of its own beside Cake's app tables.
        const legacy = await database.pool.query<{ present: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS present',
          ['durable_entries'],
        )
        expect(legacy.rows[0]?.present).toBe(false)

        // The thread row itself is still in Cake's tables, which is where its own readers look for it.
        const row = await database.pool.query<{ durable_conversation_id: string }>(
          `SELECT durable_conversation_id FROM ${database.schema.tables.chatThreads} WHERE id = $1`,
          [thread.id],
        )
        expect(row.rows[0]?.durable_conversation_id).toBe(String(thread.durableConversationId))

        // Reading a thread the log does not have answers 404 rather than a storage error.
        await expect(agent.messages('00000000-0000-4000-8000-000000000000', { limit: 5 }))
          .rejects.toMatchObject({ code: 'THREAD_NOT_FOUND' })
      } finally {
        await agent.close()
        await opened.dispose()
      }
    }, 120_000)

    it('keeps a submitted turn, and a reopened harness reads it back as the transcript Cake renders', async () => {
      // The model is a stub: what is under test is the log on Postgres, not a provider. The log gets a schema of its own
      // in this case's database, which is where chord-postgres puts its tables, so no other suite can see them.
      const faux = fauxProvider({ provider: 'faux', models: [{ id: 'cake' }] })
      const models = createModels()
      models.setProvider(faux.provider)
      faux.setResponses([() => fauxAssistantMessage('the answer from chord-postgres')])
      const registry = createRegistry()
      const schema = `cake_durable_${Math.random().toString(36).slice(2, 8)}`
      const opened = await openTestDatabase()
      const open = () => postgresStorage({ connection: opened.url, schema, owner: 'cake' }, CONTEXT)

      try {
        const conversationId = await (async (): Promise<ConversationId> => {
          const storage = await open()
          const harness = await Harness.open(storage, { models, registry }, CONTEXT)
          try {
            const conversation = await harness.createConversation(
              {
                ownership: { kind: 'ownerless' },
                agent: { model: { provider: 'faux', modelId: 'cake' }, thinkingLevel: 'low', tools: [] },
              },
              CONTEXT,
            )
            const submission = await conversation.submit({ type: 'input', content: 'hello' }, CONTEXT)
            await submission.wait(CONTEXT)

            return conversation.id
          } finally {
            // Closing the harness closes the storage and its pool: what follows reads the database, not a cache.
            await harness.close(CONTEXT)
          }
        })()

        const storage = await open()
        const harness = await Harness.open(storage, { models, registry }, CONTEXT)
        try {
          const conversation = await harness.conversation(conversationId, CONTEXT)
          if (conversation === undefined) throw new Error('the conversation did not survive the reopen')
          const page = await conversation.entries({ order: 'ascending' }, 50, undefined, CONTEXT)
          expect(chatMessages(page.items)).toMatchObject([
            { role: 'user', text: 'hello' },
            { role: 'assistant', text: 'the answer from chord-postgres' },
          ])
        } finally {
          await harness.close(CONTEXT)
        }
      } finally {
        // The database goes with the schema chord-postgres created inside it.
        await opened.dispose()
      }
    }, 120_000)
  })
}
