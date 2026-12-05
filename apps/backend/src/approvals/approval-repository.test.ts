import { afterAll, describe, expect, it } from 'vitest'

import { AgentRepository } from '../agents/agent-repository.js'
import { DelegationRepository } from '../delegations/delegation-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { SubagentRepository } from '../subagents/subagent-repository.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { ApprovalRepository } from './approval-repository.js'
import { DEFAULT_APPROVAL_POLICY, EMPTY_APPROVAL_POLICY } from './policy.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets its own table prefix. Without the variable the file reports nothing instead of failing.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('ApprovalRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  const created: string[] = []
  let caseIndex = 0


  interface Repos {
    readonly approvals: ApprovalRepository
    readonly agents: AgentRepository
    readonly projects: ProjectRepository
    readonly threads: ThreadRepository
    readonly subagents: SubagentRepository
    readonly delegations: DelegationRepository
    readonly ownerId: string
  }

  const withRepos = async (use: (repos: Repos) => Promise<void>): Promise<void> => {
    const prefix = `p${run}${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    const { schema } = database
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, schema)
      await use({
        approvals: new ApprovalRepository(database.pool, schema),
        agents: new AgentRepository(database.pool, schema),
        projects: new ProjectRepository(database.pool, schema),
        threads: new ThreadRepository(database.pool, schema),
        subagents: new SubagentRepository(database.pool, schema),
        delegations: new DelegationRepository(database.pool, schema),
        ownerId,
      })
    } finally {
      await database.close()
    }
  }

  afterAll(async () => {
    if (created.length === 0 || url === undefined) return
    const database = await openCakeDatabase(url, { prefix: `cleanup${run}` })
    try {
      for (const table of created) await database.pool.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
    } finally {
      await database.close()
    }
  })

  describe('ApprovalRepository', () => {
    it('stores an agent policy as a layer and reads it back unchanged', async () => {
      await withRepos(async ({ agents, projects, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const created = await agents.createForProject(project.id, {
          name: 'Cautious',
          approvalPolicy: {
            tools: { bash: 'ask' },
            commands: [{ id: 'npm-publish', label: 'publishes a package', pattern: '\\bnpm\\s+publish\\b', decision: 'deny' }],
            outsideWorkspace: 'deny',
          },
        })

        // A new row with nothing of its own hands every decision to the layers under it.
        const plain = await agents.createForProject(project.id, { name: 'Plain' })
        expect(plain.approvalPolicy).toEqual(EMPTY_APPROVAL_POLICY)

        await expect(agents.find(created.id)).resolves.toMatchObject({
          approvalPolicy: {
            tools: { bash: 'ask' },
            outsideWorkspace: 'deny',
            commands: [{ id: 'npm-publish', decision: 'deny' }],
          },
        })
      })
    })

    it('rewrites one field of a policy without disturbing the rest', async () => {
      await withRepos(async ({ agents, projects, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const agent = await agents.createForProject(project.id, {
          name: 'Cautious',
          approvalPolicy: { tools: { bash: 'ask' }, commands: [], outsideWorkspace: 'deny' },
        })

        const edited = await agents.update(agent.id, {
          approvalPolicy: { tools: { bash: 'deny' }, commands: [], outsideWorkspace: undefined },
        })

        expect(edited?.approvalPolicy).toEqual({ tools: { bash: 'deny' }, commands: [] })
      })
    })

    it('folds the defaults, the agent and the project into the policy of a conversation', async () => {
      await withRepos(async ({ approvals, agents, projects, threads, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        await projects.update(project.id, {
          approvalPolicy: {
            tools: { web_fetch: 'deny' },
            commands: [{ id: 'docker-push', label: 'publishes an image', pattern: '\\bdocker\\s+push\\b', decision: 'deny' }],
            outsideWorkspace: undefined,
          },
        })
        const agent = await agents.createForProject(project.id, {
          name: 'Cautious',
          approvalPolicy: { tools: { bash: 'allow' }, commands: [], outsideWorkspace: 'ask' },
        })
        const thread = await threads.create(ownerId, 4711, { projectId: project.id, agentId: agent.id })

        const policy = await approvals.policyFor(thread.durableConversationId)

        // `trigger_create` is in Cake's own default ask list: a trigger keeps firing after the conversation ends.
        expect(policy.tools).toEqual({ bash: 'allow', web_fetch: 'deny', trigger_create: 'ask' })
        expect(policy.outsideWorkspace).toBe('ask')
        // The project's rule is tried before Cake's own list, and both are there.
        expect(policy.commands.map((rule) => rule.id)[0]).toBe('docker-push')
        expect(policy.commands.some((rule) => rule.id === 'git-push')).toBe(true)
      })
    })

    it('answers with the built-in policy for a conversation nothing says anything about', async () => {
      await withRepos(async ({ approvals }) => {
        await expect(approvals.policyFor(999_999)).resolves.toEqual(DEFAULT_APPROVAL_POLICY)
      })
    })

    it('reads a sub agent conversation mode from its parent thread, which is how YOLO is inherited', async () => {
      await withRepos(async ({ approvals, agents, projects, threads, subagents, delegations, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const parentAgent = await agents.createForProject(project.id, { name: 'Build' })
        const subagent = await subagents.createForProject(project.id, {
          name: 'Reviewer',
          modelId: 'default',
          allowedModels: ['default'],
          callableBy: [parentAgent.id],
        })
        const thread = await threads.create(ownerId, 4812, { projectId: project.id, agentId: parentAgent.id })
        await delegations.start({
          id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
          parentThreadId: thread.id,
          parentConversationId: 4812,
          parentTaskId: 9,
          parentCallId: 'call-1',
          subagentId: subagent.id,
          childConversationId: 4813,
          worktreePath: null,
          worktreeBranch: null,
          todoItemId: null,
        })

        // A conversation a person starts asks, and a thread a trigger fires starts the same way.
        expect(thread.permissionMode).toBe('ask')
        await expect(approvals.decisionsFor(4812)).resolves.toMatchObject({ mode: 'ask' })
        await expect(approvals.decisionsFor(4813)).resolves.toMatchObject({ mode: 'ask' })

        await threads.setPermissionMode(thread.id, 'yolo')
        // The sub agent has no row of its own: the delegation's parent thread is what the gate reads for its calls.
        await expect(approvals.decisionsFor(4813)).resolves.toMatchObject({ mode: 'yolo' })
        // A conversation nothing names answers with the built-in policy and the default mode.
        await expect(approvals.decisionsFor(999_998)).resolves.toMatchObject({ mode: 'ask' })
      })
    })

    it('finds the same layers for a delegation child through its parent thread', async () => {
      await withRepos(async ({ approvals, agents, projects, threads, subagents, delegations, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        await projects.update(project.id, {
          approvalPolicy: { tools: {}, commands: [], outsideWorkspace: 'deny' },
        })
        const parentAgent = await agents.createForProject(project.id, { name: 'Build' })
        const subagent = await subagents.createForProject(project.id, {
          name: 'Reviewer',
          modelId: 'default',
          allowedModels: ['default'],
          callableBy: [parentAgent.id],
        })
        const thread = await threads.create(ownerId, 4712, { projectId: project.id, agentId: parentAgent.id })
        await delegations.start({
          id: '0f9e8d7c-6b5a-4c3d-2e1f-0a9b8c7d6e5f',
          parentThreadId: thread.id,
          parentConversationId: 4712,
          parentTaskId: 9,
          parentCallId: 'call-1',
          subagentId: subagent.id,
          childConversationId: 4713,
          worktreePath: null,
          worktreeBranch: null,
          todoItemId: null,
        })

        // A sub agent has no policy of its own in these screens, so the project's layer is what decides its calls.
        await expect(approvals.policyFor(4713)).resolves.toMatchObject({ outsideWorkspace: 'deny' })
      })
    })
  })
}
