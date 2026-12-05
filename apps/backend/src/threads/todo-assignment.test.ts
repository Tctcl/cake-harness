import fastify from 'fastify'
import { Client } from 'pg'
import type { FastifyInstance } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'

import type { Agent } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { executeTodoComplete, executeTodoUpdate } from '../capabilities/todos.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { threadRoutes } from '../routes/threads.js'
import { openCakeDatabase } from '../storage/postgres/index.js'
import { SubagentRepository } from '../subagents/subagent-repository.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import { PostgresConversationTodos } from './conversation-todos.js'
import { assigneesOf, todoViewOf } from './todo-view.js'
import { assigningDelegations } from '../delegations/assign-todo.js'
import { DelegationRepository } from '../delegations/delegation-repository.js'

/**
 * A todo item can belong to a sub agent, and that is what decides whether the one-in-progress rule applies to it: the
 * agent works on one thing at a time, several sub agents do not. Everything here runs against a real server, because the
 * rules live in SQL as much as in the tool — the timestamps and the link are columns, and a fake list would prove
 * nothing about them.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('todos assigned to a sub agent (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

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
  }, 60_000)

  const PARENT_CONVERSATION_ID = 4712

  interface Workspace {
    readonly todos: PostgresConversationTodos
    readonly delegations: DelegationRepository
    readonly threadId: string
    readonly subagentId: string
    /** A delegation of this conversation, live and ready to be named by an item. */
    readonly startDelegation: (id: string, childConversationId: number) => Promise<void>
  }

  /** One case, its own tables, its own project, agent, sub agent and thread. */
  const withWorkspace = async (use: (workspace: Workspace) => Promise<void>): Promise<void> => {
    const prefix = `ta${run}${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(database.schema.tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, database.schema)
      const projects = new ProjectRepository(database.pool, database.schema)
      const agents = new AgentRepository(database.pool, database.schema)
      const subagents = new SubagentRepository(database.pool, database.schema)
      const threads = new ThreadRepository(database.pool, database.schema)
      const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
      const agent = await agents.createForProject(project.id, { name: 'Build' })
      const subagent = await subagents.createForProject(project.id, {
        name: 'Reviewer',
        modelId: 'default',
        allowedModels: ['default'],
        callableBy: [agent.id],
      })
      const thread = await threads.create(ownerId, PARENT_CONVERSATION_ID, { projectId: project.id, agentId: agent.id })

      const delegations = new DelegationRepository(database.pool, database.schema)
      await use({
        todos: new PostgresConversationTodos(database.pool, database.schema),
        delegations,
        threadId: thread.id,
        subagentId: subagent.id,
        startDelegation: async (id, childConversationId) => {
          await delegations.start({
            id,
            parentThreadId: thread.id,
            parentConversationId: PARENT_CONVERSATION_ID,
            parentTaskId: 9,
            parentCallId: `call-${id}`,
            subagentId: subagent.id,
            childConversationId,
            worktreePath: null,
            worktreeBranch: null,
            todoItemId: null,
          })
        },
      })
    } finally {
      await database.close()
    }
  }

  const toolApi = {
    conversationId: PARENT_CONVERSATION_ID,
    now: () => Date.now(),
  } as unknown as Pick<ToolExecutionApi, 'conversationId' | 'now'>
  const CONTEXT = undefined as unknown as Parameters<typeof executeTodoComplete>[3]

  /** The two tools as the registry builds them: the real list, and the real delegations to check a link against. */
  const tools = (workspace: Workspace) => ({
    todos: workspace.todos,
    delegations: workspace.delegations,
  })

  const text = (result: ToolExecutionResult): string =>
    (result.output ?? []).flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n')

  describe('todos assigned to a sub agent', () => {
    it('refuses two items in progress when the agent works on both itself', async () => {
      await withWorkspace(async (workspace) => {
        const result = await executeTodoUpdate({
          items: [
            { title: 'Fix ERC wiring', status: 'in_progress' },
            { title: 'BOM', status: 'in_progress' },
          ],
        }, toolApi, tools(workspace))

        expect(result.isError).toBe(true)
        expect(text(result)).toContain('At most one item can be in progress')
        await expect(workspace.todos.read(PARENT_CONVERSATION_ID)).resolves.toEqual([])
      })
    }, 30_000)

    it('lets two items run in parallel when each belongs to a sub agent', async () => {
      await withWorkspace(async (workspace) => {
        const wiring = '11111111-1111-4111-8111-111111111111'
        const bom = '22222222-2222-4222-8222-222222222222'
        await workspace.startDelegation(wiring, 5_001)
        await workspace.startDelegation(bom, 5_002)

        const result = await executeTodoUpdate({
          items: [
            { title: 'Fix ERC wiring', status: 'in_progress', delegationId: wiring },
            { title: 'BOM', status: 'pending', delegationId: bom },
          ],
        }, toolApi, tools(workspace))

        expect(result.isError).toBeUndefined()
        const stored = await workspace.todos.read(PARENT_CONVERSATION_ID)
        expect(stored.map((item) => [item.title, item.status, item.delegationId])).toEqual([
          // A running child means the item is in progress, whatever status the model wrote beside the link.
          ['Fix ERC wiring', 'in_progress', wiring],
          ['BOM', 'in_progress', bom],
        ])
        expect(stored[0]?.startedAt).not.toBeNull()
      })
    }, 30_000)

    it('refuses a delegation that is not one of this conversation’s', async () => {
      await withWorkspace(async (workspace) => {
        const result = await executeTodoUpdate({
          items: [{ title: 'Fix ERC wiring', status: 'pending', delegationId: crypto.randomUUID() }],
        }, toolApi, tools(workspace))

        expect(result.isError).toBe(true)
        expect(text(result)).toContain('which is not a delegation of this conversation')
        await expect(workspace.todos.read(PARENT_CONVERSATION_ID)).resolves.toEqual([])
      })
    }, 30_000)

    it('links the item a delegation was started for, and blocks it when the child fails', async () => {
      await withWorkspace(async (workspace) => {
        const id = '33333333-3333-4333-8333-333333333333'
        const [item] = await workspace.todos.replace(PARENT_CONVERSATION_ID, [
          { title: 'Fix ERC wiring', status: 'pending' },
        ])
        if (item === undefined) throw new Error('the item was not stored')

        // The repository the delegate tool writes through: this wrapper is where a delegation moves its item.
        const delegations = assigningDelegations({ delegations: workspace.delegations, todos: workspace.todos })
        await delegations.start({
          id,
          parentThreadId: workspace.threadId,
          parentConversationId: PARENT_CONVERSATION_ID,
          parentTaskId: 9,
          parentCallId: 'call-1',
          subagentId: workspace.subagentId,
          childConversationId: 5_003,
          worktreePath: null,
          worktreeBranch: null,
          todoItemId: item.id,
        })

        const running = await workspace.todos.read(PARENT_CONVERSATION_ID)
        expect(running[0]).toMatchObject({ status: 'in_progress', delegationId: id })
        expect(running[0]?.startedAt).not.toBeNull()

        await delegations.finish(id, 'failed', 'the child gave up on the netlist')
        const [stored] = await workspace.todos.read(PARENT_CONVERSATION_ID)
        expect(stored?.status).toBe('blocked')
        expect(stored?.delegationId).toBe(id)
        expect(stored?.outcome).toBe('Sub agent Reviewer failed: the child gave up on the netlist')
      })
    }, 30_000)

    it('records the outcome and the finish of an item completed without checks', async () => {
      await withWorkspace(async (workspace) => {
        await executeTodoUpdate({ items: [{ title: 'BOM', status: 'in_progress' }] }, toolApi, tools(workspace))
        const completed = await executeTodoComplete(
          { id: 1, outcome: 'Everyone agreed on the alternates.' },
          { ...toolApi, conversation: async () => undefined } as unknown as Parameters<typeof executeTodoComplete>[1],
          tools(workspace),
          CONTEXT,
        )
        expect(completed.isError).toBeUndefined()

        const [stored] = await workspace.todos.read(PARENT_CONVERSATION_ID)
        expect(stored).toMatchObject({ status: 'done', outcome: 'Everyone agreed on the alternates.' })
        expect(stored?.startedAt).not.toBeNull()
        expect(stored?.finishedAt).not.toBeNull()
      })
    }, 30_000)
  })

  describe('the todo read model over real rows', () => {
    it('answers the route with the assignee, the timestamps, the outcome and the check output', async () => {
      await withWorkspace(async (workspace) => {
        const id = '44444444-4444-4444-8444-444444444444'
        await workspace.startDelegation(id, 5_004)
        await executeTodoUpdate({
          items: [{
            title: 'Fix ERC wiring',
            status: 'in_progress',
            delegationId: id,
            checks: [{
              name: 'erc',
              command: 'kicad-cli pcb drc',
              expect: { kind: 'exit', code: 0 },
            }],
          }],
        }, toolApi, tools(workspace))
        // A failed run is what the panel reads for its output, so it goes through the tool that runs checks.
        await executeTodoComplete({ id: 1 }, {
          ...toolApi,
          conversation: async () => undefined,
          env: {
            cwd: '/home/dev/workspace',
            exec: async (
              _command: string,
              options: { onOutput?: (text: string) => void } | undefined,
            ) => {
              // The runner keeps what the command printed, which is the tail the panel shows for a failed check.
              options?.onOutput?.('3 unconnected pads\n')

              return { ok: true as const, value: { exitCode: 3 } }
            },
          },
        } as unknown as Parameters<typeof executeTodoComplete>[1], tools(workspace), CONTEXT)

        const items = await workspace.todos.read(PARENT_CONVERSATION_ID)
        const records = await workspace.delegations.listForThread(workspace.threadId)
        const view = todoViewOf(items, { outputs: true, commands: true, assignees: assigneesOf(records) })

        const server: FastifyInstance = fastify()
        await server.register(threadRoutes, {
          // The read the route makes, over the same rows: the item, its thread's delegations, and nothing faked.
          agent: {
            thread: async (threadId: string) => (threadId === workspace.threadId ? { id: threadId } : undefined),
            todos: async (threadId: string) => threadId === workspace.threadId ? view : undefined,
            todoItem: async (threadId: string, itemId: number) =>
              threadId === workspace.threadId ? view.items.find((item) => item.id === itemId) : undefined,
          } as unknown as Agent,
        })

        try {
          const response = await server.inject({ method: 'GET', url: `/threads/${workspace.threadId}/todos` })
          expect(response.statusCode).toBe(200)
          const [item] = response.json<typeof view>().items
          if (item === undefined) throw new Error('the route listed nothing')

          expect(item.assignee).toMatchObject({ delegationId: id, name: 'Reviewer', status: 'running' })
          expect(item.startedAt).not.toBeNull()
          expect(item.finishedAt).toBeNull()
          expect(item.outcome).toBe('')
          // The status the item shows is the one the check run left: a failing run keeps it in progress.
          expect(item.status).toBe('in_progress')
          expect(item.results['erc']?.output).toContain('3 unconnected pads')

          const one = await server.inject({ method: 'GET', url: `/threads/${workspace.threadId}/todos/1` })
          expect(one.statusCode).toBe(200)
          expect(one.json()).toMatchObject({ id: 1, assignee: { name: 'Reviewer' } })
        } finally {
          await server.close()
        }
      })
    }, 30_000)
  })
}
