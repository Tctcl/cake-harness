import type { Pool } from 'pg'
import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import { CapabilityLinks } from '../capabilities/capability-links.js'
import { ToolRepository } from '../capabilities/tool-repository.js'
import { DEFAULT_AGENT_ID, DEFAULT_WORKSPACE_ID, PLAN_AGENT_INSTRUCTIONS } from '../workspaces/defaults.js'
import type { Workspace } from '../workspaces/workspace-repository.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import { AgentRepository } from './agent-repository.js'
import { GLOBAL_PLAN_TOOL_NAMES, seedGlobalAgents } from './global-defaults.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets its own table prefix. Without the variable the file reports nothing instead of failing.
 */
/** The image a workspace records until its container is first started. */

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('AgentRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  interface Repos {
    readonly agents: AgentRepository
    readonly workspaces: WorkspaceRepository
    readonly threads: ThreadRepository
    readonly links: CapabilityLinks
    readonly tools: ToolRepository
    readonly ownerId: string
    /** The open pool and its schema, for the invariants Postgres itself enforces. */
    readonly pool: Pool
    readonly schema: ReturnType<typeof createSchema>
  }

  const withAgents = async (use: (repos: Repos) => Promise<void>): Promise<void> => {
    const prefix = `a${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    const { schema } = database
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, schema)
      await use({
        agents: new AgentRepository(database.pool, schema),
        workspaces: new WorkspaceRepository(database.pool, schema),
        threads: new ThreadRepository(database.pool, schema),
        links: new CapabilityLinks(database.pool, schema),
        tools: new ToolRepository(database.pool, schema),
        ownerId,
        pool: database.pool,
        schema,
      })
    } finally {
      await database.close()
    }
  }

  const otherWorkspace = (workspaces: WorkspaceRepository, ownerId: string): Promise<Workspace> =>
    workspaces.create(ownerId, { name: 'Platform' })

  describe('AgentRepository', () => {
    it('lists a workspace’s own agent and the global Build and Plan beside it', async () => {
      await withAgents(async ({ agents }) => {
        const all = await agents.list(DEFAULT_WORKSPACE_ID)

        // By name: Build and Plan are global; General is General's own default.
        expect(all.map((agent) => agent.name)).toEqual(['Build', 'General', 'Plan'])
        expect(all.find((agent) => agent.id === DEFAULT_AGENT_ID)).toMatchObject({
          workspaceId: DEFAULT_WORKSPACE_ID,
          isDefault: true,
          allowAll: true,
          systemPromptAppend: '',
          instructions: '',
        })
        // The workspace's own default outranks the global one.
        await expect(agents.default(DEFAULT_WORKSPACE_ID)).resolves.toMatchObject({
          id: DEFAULT_AGENT_ID,
        })
      })
    })

    it('gives a new workspace no agent of its own and answers with the global Build and Plan', async () => {
      await withAgents(async ({ agents, workspaces, links, tools, ownerId, pool, schema }) => {
        // A boot syncs the registry before the seed; here the catalog is written first in the same order.
        await tools.sync(ownerId, [...GLOBAL_PLAN_TOOL_NAMES].map((name) => ({ name })))
        await seedGlobalAgents(pool, schema)
        const workspace = await otherWorkspace(workspaces, ownerId)
        const all = await agents.list(workspace.id)
        const build = all.find((agent) => agent.name === 'Build')
        const plan = all.find((agent) => agent.name === 'Plan')

        // Only the two globals: a new workspace is not seeded with a pair of its own any more.
        expect(all).toHaveLength(2)
        expect(build).toMatchObject({
          workspaceId: null,
          isDefault: true,
          allowAll: true,
          systemPromptAppend: '',
        })
        expect(plan).toMatchObject({
          workspaceId: null,
          isDefault: false,
          allowAll: false,
          description: 'Read-only: explores and plans, never edits.',
          systemPromptAppend: '',
          instructions: PLAN_AGENT_INSTRUCTIONS,
        })
        await expect(agents.default(workspace.id)).resolves.toMatchObject({ name: 'Build', workspaceId: null })
        if (plan === undefined) throw new Error('Plan was not seeded')
        const granted = await links.readAgent(plan.id)
        const catalog = await tools.list(ownerId)
        expect(granted.tools.map((id) => catalog.find((tool) => tool.id === id)?.name).sort()).toEqual([
          'ask_user',
          'find',
          'git',
          'grep',
          'ls',
          'project_item_add',
          'project_link',
          'project_read',
          'read',
          'todo_update',
          'web_fetch',
        ])
        // Plan may write the list it is planning, but never complete an item: that runs the container's checks.
        expect(granted.tools.map((id) => catalog.find((tool) => tool.id === id)?.name)).not.toContain('todo_complete')
        expect(granted.skills).toEqual([])
      })
    })

    it('creates a global profile once per owner and keeps exactly one global default', async () => {
      await withAgents(async ({ agents, ownerId, pool, schema }) => {
        const global = await agents.createGlobal(ownerId, { name: 'Global reviewer' })
        expect(global).toMatchObject({ ownerId, workspaceId: null, isDefault: false })

        const globals = await agents.listGlobal(ownerId, 'agent')
        expect(globals.map((agent) => agent.name)).toEqual(['Build', 'Global reviewer', 'Plan'])
        // Another kind is not in this list; sub agents have their own.
        await expect(agents.listGlobal(ownerId, 'subagent')).resolves.toMatchObject([{ name: 'Explore' }])

        // The database holds one default per owner: a second global default is refused, not resolved by luck.
        await expect(
          pool.query(`UPDATE ${schema.tables.agents} SET is_default = true WHERE id = $1`, [global.id]),
        ).rejects.toThrow(/agents_one_global_default/)
      })
    })

    it('records a profile with its own instructions', async () => {
      await withAgents(async ({ agents, workspaces, ownerId }) => {
        const workspace = await otherWorkspace(workspaces, ownerId)

        const agent = await agents.create(workspace.id, {
          name: 'Reviewer',
          allowAll: false,
          systemPromptAppend: 'You review code.',
          instructions: 'Never edit.',
        })

        expect(agent).toMatchObject({
          workspaceId: workspace.id,
          name: 'Reviewer',
          isDefault: false,
          allowAll: false,
          systemPromptAppend: 'You review code.',
          instructions: 'Never edit.',
        })
      })
    })

    it('narrows an existing agent', async () => {
      await withAgents(async ({ agents, workspaces, ownerId }) => {
        const workspace = await otherWorkspace(workspaces, ownerId)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })

        expect(agent.allowAll).toBe(true)
        await expect(agents.update(agent.id, { allowAll: false })).resolves.toMatchObject({
          allowAll: false,
        })
      })
    })

    it('edits the default agent like any other, run settings included', async () => {
      await withAgents(async ({ agents }) => {
        const edited = await agents.update(DEFAULT_AGENT_ID, {
          name: 'Assistant',
          modelId: 'kimi-k3',
          thinkingLevel: 'high',
        })

        expect(edited).toMatchObject({ name: 'Assistant', modelId: 'kimi-k3', thinkingLevel: 'high', credentialId: null })
        // null hands the model back to the default.
        await expect(agents.update(DEFAULT_AGENT_ID, { modelId: null })).resolves.toMatchObject({ modelId: null })
      })
    })

    it('refuses to archive or delete the default agent', async () => {
      await withAgents(async ({ agents }) => {
        await expect(agents.archive(DEFAULT_AGENT_ID)).rejects.toMatchObject({
          code: 'AGENT_IMMUTABLE',
          statusCode: 403,
        })
        await expect(agents.archive(DEFAULT_AGENT_ID)).rejects.toMatchObject({
          code: 'AGENT_IMMUTABLE',
        })
        await expect(agents.restore(DEFAULT_AGENT_ID)).rejects.toMatchObject({
          code: 'AGENT_IMMUTABLE',
        })
        await expect(agents.remove(DEFAULT_AGENT_ID)).rejects.toMatchObject({
          code: 'AGENT_IMMUTABLE',
        })
      })
    })

    it('archives an agent with its threads and restores only the agent', async () => {
      await withAgents(async ({ agents, workspaces, threads, ownerId }) => {
        const workspace = await otherWorkspace(workspaces, ownerId)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        const thread = await threads.create(ownerId, 1, {
          workspaceId: workspace.id,
          agentId: agent.id,
        })

        const archived = await agents.archive(agent.id)
        expect(archived?.archivedAt).toBeInstanceOf(Date)
        // The workspace's own default agent stays live; the archived listing holds this one alone.
        await expect(agents.list(workspace.id)).resolves.toMatchObject([{ name: 'Build', isDefault: true }, { name: 'Plan', isDefault: false }])
        await expect(agents.list(workspace.id, { archived: true })).resolves.toMatchObject([
          { id: agent.id },
        ])
        await expect(threads.list(ownerId)).resolves.toHaveLength(0)

        const restored = await agents.restore(agent.id)
        expect(restored?.archivedAt).toBeNull()
        await expect(agents.list(workspace.id)).resolves.toMatchObject([{ name: 'Build' }, { name: 'Plan' }, { id: agent.id }])
        await expect(threads.list(ownerId)).resolves.toHaveLength(0)
        await expect(threads.list(ownerId, { archived: true })).resolves.toMatchObject([
          { id: thread.id },
        ])
      })
    })

    it('refuses to remove a live agent', async () => {
      await withAgents(async ({ agents, workspaces, ownerId }) => {
        const workspace = await otherWorkspace(workspaces, ownerId)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })

        await expect(agents.remove(agent.id)).rejects.toMatchObject({
          code: 'AGENT_NOT_ARCHIVED',
          statusCode: 409,
        })
      })
    })

    it('refuses to remove an archived agent holding a thread restored on its own', async () => {
      await withAgents(async ({ agents, workspaces, threads, ownerId }) => {
        const workspace = await otherWorkspace(workspaces, ownerId)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        const thread = await threads.create(ownerId, 1, {
          workspaceId: workspace.id,
          agentId: agent.id,
        })

        await agents.archive(agent.id)
        await threads.restore(thread.id)

        await expect(agents.remove(agent.id)).rejects.toMatchObject({
          code: 'AGENT_IN_USE',
          statusCode: 409,
        })
      })
    })

    it('refuses to add or edit an agent in an archived workspace', async () => {
      await withAgents(async ({ agents, workspaces, ownerId }) => {
        const workspace = await otherWorkspace(workspaces, ownerId)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        await workspaces.archive(workspace.id)

        await expect(agents.create(workspace.id, { name: 'Other' })).rejects.toMatchObject({
          code: 'WORKSPACE_ARCHIVED',
          statusCode: 409,
        })
        await expect(agents.update(agent.id, { name: 'Other' })).rejects.toMatchObject({
          code: 'WORKSPACE_ARCHIVED',
        })
      })
    })

    it('deletes an archived agent and answers undefined afterwards', async () => {
      await withAgents(async ({ agents, workspaces, ownerId }) => {
        const workspace = await otherWorkspace(workspaces, ownerId)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        await agents.archive(agent.id)

        await expect(agents.remove(agent.id)).resolves.toBe(true)
        await expect(agents.remove(agent.id)).resolves.toBe(false)
        await expect(agents.find(agent.id)).resolves.toBeUndefined()
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created) {
        const drop = `DROP TABLE IF EXISTS ${table} CASCADE`
        await client.query(drop)
      }
    } finally {
      await client.end()
    }
  })
}
