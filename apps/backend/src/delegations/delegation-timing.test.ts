import fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Harness } from '@earendil-works/pi-durable'

import type { Agent } from '../agent.js'
import { readDelegationUpdate } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { threadRoutes } from '../routes/threads.js'
import { openCakeDatabase } from '../storage/postgres/index.js'
import { SubagentRepository } from '../subagents/subagent-repository.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import { DelegationRepository } from './delegation-repository.js'

/**
 * The delegation's clock, over a real server: the two columns the repository writes are what the panel ticks from, so
 * this suite starts and finishes a delegation in Postgres and reads the frames and the route back.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('a delegation’s timestamps (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  afterAll(async () => {
    if (created.length === 0) return
    const database = await openCakeDatabase(url, { prefix: `cleanup${run}` })
    try {
      for (const table of created) await database.pool.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
    } finally {
      await database.close()
    }
  })

  const DELEGATION_ID = '0f9e8d7c-6b5a-4c3d-2e1f-0a9b8c7d6e5f'
  const PARENT_CONVERSATION_ID = 4712
  const CHILD_CONVERSATION_ID = 4713

  /**
   * A started delegation, its project, agent and sub agent, all in this case's own prefix. The child conversation lives
   * in pi-durable's log rather than in these tables, so nothing has to exist behind its number for the read model.
   */
  const withDelegation = async (
    use: (context: {
      readonly delegations: DelegationRepository
      readonly thread: { readonly id: string }
    }) => Promise<void>,
  ): Promise<void> => {
    const prefix = `dt${run}${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(database.schema.tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, database.schema)
      const projects = new ProjectRepository(database.pool, database.schema)
      const agents = new AgentRepository(database.pool, database.schema)
      const subagents = new SubagentRepository(database.pool, database.schema)
      const threads = new ThreadRepository(database.pool, database.schema)
      const delegations = new DelegationRepository(database.pool, database.schema)

      const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
      const agent = await agents.createForProject(project.id, { name: 'Build' })
      const subagent = await subagents.createForProject(project.id, {
        name: 'Reviewer',
        modelId: 'default',
        allowedModels: ['default'],
        callableBy: [agent.id],
      })
      const thread = await threads.create(ownerId, PARENT_CONVERSATION_ID, { projectId: project.id, agentId: agent.id })
      await delegations.start({
        id: DELEGATION_ID,
        parentThreadId: thread.id,
        parentConversationId: PARENT_CONVERSATION_ID,
        parentTaskId: 9,
        parentCallId: 'call-1',
        subagentId: subagent.id,
        childConversationId: CHILD_CONVERSATION_ID,
        worktreePath: null,
        worktreeBranch: null,
        todoItemId: null,
      })

      await use({ delegations, thread })
    } finally {
      await database.close()
    }
  }

  /** The child's own conversation is not in this database, so the frame is read with nothing behind it. */
  const emptyHarness = {
    conversation: async () => undefined,
    snapshot: async () => undefined,
  } as unknown as Pick<Harness, 'conversation' | 'snapshot'>

  describe('a delegation’s timestamps', () => {
    it('carries its start while it runs and its finish once it ends', async () => {
      await withDelegation(async ({ delegations, thread }) => {
        const running = (await delegations.listForThread(thread.id))[0]
        if (running === undefined) throw new Error('the delegation was not stored')
        expect(running.finishedAt).toBeNull()

        const started = await readDelegationUpdate(emptyHarness, running)
        expect(started.startedAt).toBe(running.startedAt.getTime())
        // The column defaults to `now()`, so a real start is never far from the read that follows it.
        expect(Math.abs(Date.now() - started.startedAt)).toBeLessThan(60_000)
        expect(started.finishedAt).toBeNull()

        await delegations.finish(DELEGATION_ID, 'done', 'Reviewed the diff')

        const finished = (await delegations.listForThread(thread.id))[0]
        if (finished === undefined) throw new Error('the delegation disappeared')
        const ended = await readDelegationUpdate(emptyHarness, finished)
        expect(ended.status).toBe('done')
        expect(ended.finishedAt).toBe(finished.finishedAt?.getTime())
        expect(ended.finishedAt).toBeGreaterThanOrEqual(ended.startedAt)
      })
    })

    it('answers the threads/delegations route with those timestamps as ISO strings', async () => {
      await withDelegation(async ({ delegations, thread }) => {
        await delegations.finish(DELEGATION_ID, 'failed', 'the child gave up')
        const stored = (await delegations.listForThread(thread.id))[0]
        if (stored === undefined) throw new Error('the delegation was not stored')

        const server: FastifyInstance = fastify()
        await server.register(threadRoutes, {
          // Only the two reads this route makes: the thread must exist, and its delegations come from Postgres.
          agent: {
            thread: async (id: string) => (id === thread.id ? { id: thread.id } : undefined),
            delegations: async (id: string) => await delegations.listForThread(id),
          } as unknown as Agent,
        })

        try {
          const response = await server.inject({ method: 'GET', url: `/threads/${thread.id}/delegations` })
          expect(response.statusCode).toBe(200)
          const [delegation] = response.json<{
            delegations: { id: string; status: string; startedAt: string; finishedAt: string | null }[]
          }>().delegations
          if (delegation === undefined) throw new Error('the route listed nothing')
          expect(delegation.id).toBe(DELEGATION_ID)
          expect(delegation.status).toBe('failed')
          expect(Date.parse(delegation.startedAt)).toBe(stored.startedAt.getTime())
          expect(delegation.finishedAt).not.toBeNull()
          expect(Date.parse(String(delegation.finishedAt))).toBe(stored.finishedAt?.getTime())
        } finally {
          await server.close()
        }
      })
    })
  })
}
