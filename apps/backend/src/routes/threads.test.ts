import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { DEFAULT_MODEL_KEY, modelCatalogOf } from '../agents/run-settings.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import type { ThreadInsights } from '../insights.js'
import { AppError } from '../errors.js'
import { AccountRepository } from '../providers/accounts.js'
import type { GlobalModel } from '../providers/model-list.js'
import { buildServer } from '../server.js'
import { CURRENT_SCHEMA_VERSION } from '../storage/postgres/schema.js'
import type { TestDatabase } from '../test/postgres/database.js'
import { openTestDatabase } from '../test/postgres/database.js'
import type { TodoItem } from '../threads/conversation-todos.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'
import { assigneesOf, todoViewOf } from '../threads/todo-view.js'
import { switchThreadAgent as switchAgent } from '../threads/agent-switch.js'
import { switchPermissionMode } from '../approvals/permission-mode-switch.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import { updateThreadRunSettings } from '../threads/thread-run-settings.js'
import { ProjectRepository } from '../projects/project-repository.js'

/** One conversation's insights, shaped exactly as the durable derivation returns them. */
const insightsFixture: ThreadInsights = {
  context: {
    tokens: 26_000,
    window: 100_000,
    share: 0.26,
    compactionThreshold: 83_616,
    compactionShare: 0.83616,
    prompt: { system: 1_200, tools: 900, reminders: 220 },
    contributions: [{ name: 'bash', label: 'pnpm test', tokens: 2_000, share: 2000 / 26_000 }],
  },
  totals: { calls: 1, input: 20_000, output: 500, cacheRead: 5_000, cacheWrite: 1_000, cost: 0.02, cacheHitRate: 0.2 },
  calls: [
    {
      laneId: 'main',
      lane: 'Main agent',
      index: 1,
      at: 1_000,
      provider: 'opencode-go',
      model: DEFAULT_MODEL_KEY,
      input: 20_000,
      output: 500,
      cacheRead: 5_000,
      cacheWrite: 1_000,
      cost: 0.02,
      contextTokens: 26_000,
      window: 100_000,
      share: 0.26,
    },
  ],
  compactions: [{ at: 900, reason: 'threshold' }],
  lanes: [
    {
      id: 'main',
      name: 'Main agent',
      kind: 'main',
      status: null,
      segments: [
        { kind: 'model', category: 'model', name: DEFAULT_MODEL_KEY, start: 600, end: 1_000 },
        { kind: 'tool', category: 'shell', name: 'bash', start: 1_000, end: 1_600 },
      ],
    },
    { id: 'delegation-1', name: 'Reviewer', kind: 'subagent', status: 'done', segments: [] },
  ],
  models: [
    {
      provider: 'opencode-go',
      model: DEFAULT_MODEL_KEY,
      calls: 1,
      input: 20_000,
      output: 500,
      cacheRead: 5_000,
      cacheWrite: 1_000,
      cost: 0.02,
    },
  ],
  agents: [
    {
      id: 'main',
      name: 'Main agent',
      kind: 'main',
      calls: 1,
      input: 20_000,
      output: 500,
      cacheRead: 5_000,
      cacheWrite: 1_000,
      cost: 0.02,
    },
    { id: 'delegation-1', name: 'Reviewer', kind: 'subagent', calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  ],
  tools: [{ name: 'bash', category: 'shell', totalMs: 600, calls: 1, averageMs: 600 }],
  truncated: false,
}

/** One turn's diff, shaped exactly as the store parser and the route carry it. */
const diffFixture = {
  turn: 2,
  sha: 'abc123',
  base: 'def456',
  truncated: false,
  files: [{
    path: 'board/placement.kicad_pcb',
    status: 'modified' as const,
    added: 1,
    deleted: 1,
    binary: false,
    hunks: [{ header: '@@ -1,2 +1,2 @@', lines: [' placed', '-old', '+new'] }],
  }],
}

/** The delegation the fixture's first item belongs to. */
const ROUTE_DELEGATION_ID = '0f9e8d7c-6b5a-4c3d-2e1f-0a9b8c7d6e5f'

/**
 * One conversation's task list. Built by the read model itself rather than written out by hand: the route's response
 * schema is `additionalProperties: false`, so this fixture is what proves every field the panel reads — the assignee,
 * the item's own timestamps, its outcome and the check output — survives the trip.
 */
const todoItems: readonly TodoItem[] = [
  {
    id: 1,
    position: 0,
    title: 'Fix ERC wiring',
    detail: 'Route the gate drivers to the half bridge.',
    status: 'in_progress',
    checks: [{
      kind: 'command',
      name: 'erc',
      command: 'kicad-cli pcb drc',
      expect: { kind: 'exit', code: 0 },
      timeoutSeconds: 60,
    }],
    results: {
      erc: { passed: false, exitCode: 3, at: 1_700_000_000_000, durationMs: 1_200, output: '3 unconnected pads' },
    },
    verifiedEntry: null,
    verifiedAt: null,
    delegationId: ROUTE_DELEGATION_ID,
    startedAt: 1_700_000_000_000,
    finishedAt: null,
    outcome: '',
  },
  {
    id: 2,
    position: 1,
    title: 'BOM',
    detail: '',
    status: 'done',
    checks: [],
    results: {},
    verifiedEntry: 12,
    verifiedAt: 1_700_000_000_000,
    delegationId: null,
    startedAt: 1_699_999_000_000,
    finishedAt: 1_700_000_000_000,
    outcome: 'Everyone agreed on the alternates.',
  },
]

const todosFixture = todoViewOf(todoItems, {
  outputs: true,
  commands: true,
  assignees: assigneesOf([{
    id: ROUTE_DELEGATION_ID,
    subagentId: '8a7b6c5d-4e3f-4a2b-9c1d-0e1f2a3b4c5d',
    subagentName: 'Reviewer',
    status: 'running',
    startedAt: new Date(1_700_000_000_000),
    finishedAt: null,
    resultSummary: null,
  }]),
})

/** The real route, repositories and migration over an isolated set of tables for each case. */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'

/**
 * The owner is bootstrapped and signed in the way `install.sh` leaves an install: the point of this suite is the routes,
 * and every one of them now needs a session. `inject` carries that session's cookie, so the cases below read as the
 * browser's requests; `close` shuts the server down.
 */
const signedIn = (server: FastifyInstance, cookie: string) => ({
  inject: async (options: InjectOptions): Promise<LightMyRequestResponse> =>
    await server.inject({ ...options, headers: { cookie, ...options.headers } }),
  close: async (): Promise<void> => {
    await server.close()
  },
})

/** What the installer does before a browser can sign in: a username and a password on the seeded owner row. */
const install = async (server: FastifyInstance, auth: AuthService): Promise<string> => {
  await auth.bootstrapOwner(OWNER, PASSWORD)
  const signedInResponse = await server.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: OWNER, password: PASSWORD },
  })
  const cookie = String(signedInResponse.headers['set-cookie'] ?? '').split(';')[0]
  if (cookie === undefined || cookie === '') throw new Error(`the owner could not sign in: ${signedInResponse.statusCode}`)

  return cookie
}

if (url === undefined) {
  describe.skip('thread run settings routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  // One database per case, dropped when the file is done with it.
  const databases: TestDatabase[] = []

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.dispose()))
  })

  const serve = async () => {
    const opened = await openTestDatabase({ max: 2 })
    databases.push(opened)
    const { pool, schema } = opened.database
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: opened.url, SECRET_KEY: 'a-test-secret-key' })

    const threads = new ThreadRepository(pool, schema)
    const agents = new AgentRepository(pool, schema)
    const projects = new ProjectRepository(pool, schema)
    const accounts = new AccountRepository(pool, schema, config.secrets)
    const project = await projects.create(LOCAL_USER_ID, { name: 'Restricted' })
    const profile = await agents.default(LOCAL_USER_ID)
    if (profile === undefined) throw new Error('the schema seeded no default agent')
    const reviewer = await agents.createForProject(project.id, { name: 'Reviewer', allowAll: false })
    const elsewhere = await projects.create(
      LOCAL_USER_ID,
      { name: 'Elsewhere' },
    )
    // Explicitly this project's own agent: `default()` answers with the global Build, shared by every project.
    const stranger = await agents.createForProject(elsewhere.id, { name: 'Stranger' })

    const key = await accounts.create(LOCAL_USER_ID, {
      provider: 'opencode-go',
      label: 'Project key',
      authMethod: 'api-key',
      billing: 'subscription',
      config: {},
      secret: 'sk-route-test',
      models: [],
    })
    const thread = await threads.create(LOCAL_USER_ID, 1, { projectId: project.id, agentId: profile.id })
    void key

    // The one merged list this suite validates against: every account is usable everywhere, so no project narrowing.
    const models: GlobalModel[] = [DEFAULT_MODEL_KEY, 'deepseek:kimi-k3'].map((modelKey) => ({
      key: modelKey,
      name: modelKey,
      vendor: modelKey.split(':')[0] ?? 'other',
      contextWindow: 100_000,
      maxOutput: 8_192,
      active: true,
      offerings: [
        {
          accountId: key.id,
          label: key.label,
          provider: key.provider,
          billing: key.billing,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          modelId: modelKey.split(':')[1] ?? modelKey,
          createdAt: key.createdAt,
        },
      ],
    }))
    const stores = {
      threads,
      agents,
      modelCatalog: async () => modelCatalogOf(models),
    }
    const dividers: string[] = []
    const modes: string[] = []
    const approved = [1]
    const stopped: string[] = []
    const restores: { turn: number; paths: readonly string[] | undefined }[] = []
    const diffed: number[] = []
    const reverted: { turn: number; path: string; hunk: number | null }[] = []
    const auth = new AuthService({ pool, schema, secrets: config.secrets })
    // Registration builds every route, while this suite exercises thread and answer endpoints through inject().
    const agent = {
      auth,
      capabilities: { skills: {} },
      thread: (id: string) => threads.find(id),
      renameThread: (id: string, title: string | null) => threads.rename(id, title),
      toolCallDetails: async (id: string, callId: string) =>
        id === thread.id && callId === 'call-full'
          ? { arguments: '{"path":"README.md"}', result: 'the complete result' }
          : undefined,
      // The durable derivation has its own unit tests; this suite checks that the route carries every field through.
      insights: async (id: string) => {
        if (id !== thread.id) {
          throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
        }

        return insightsFixture
      },
      answerQuestion: async (_id: string, _callId: string, answer: string) => {
        if (answer === 'missing') return 'not-found'
        if (answer === 'duplicate') return 'already-answered'

        return 'answered'
      },
      updateThreadRunSettings: (id: string, patch: Parameters<typeof updateThreadRunSettings>[2]) =>
        updateThreadRunSettings(stores, id, patch),
      // The context line is a durable entry; this suite records that it was asked for instead, and the switch itself is
      // the one the service uses, over the real thread row.
      setThreadPermissionMode: (id: string, mode: Parameters<typeof switchPermissionMode>[2]) =>
        switchPermissionMode(
          {
            threads,
            record: async (_switched, next) => {
              modes.push(next)
            },
            approvePending: async () => approved.length,
          },
          id,
          mode,
        ),
      // The divider's durable entry needs a harness; this suite records that it was asked for instead.
      switchThreadAgent: (id: string, agentId: string) =>
        switchAgent(
          {
            threads,
            agents,
            modelCatalog: stores.modelCatalog,
            record: async (_switched, next) => {
              dividers.push(next.name)
            },
          },
          id,
          agentId,
        ),
      // The store is the container's; this suite checks the shape the routes carry and what they name.
      snapshots: async (id: string) => id === thread.id
        ? [{
            sha: 'abc123',
            turn: 2,
            at: '2026-12-02T10:20:00+00:00',
            answer: 45,
            diff: { changed: 12, added: 1, deleted: 1 },
          }]
        : [],
      // The store is the container's; this suite checks what the route carries and what it refuses before asking.
      snapshotDiff: async (id: string, turn: number) => {
        if (id !== thread.id) {
          throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
        }
        if (turn === 9) {
          throw new AppError('there is no snapshot for turn 9', { statusCode: 404, code: 'SNAPSHOT_NOT_FOUND' })
        }
        diffed.push(turn)

        return diffFixture
      },
      revertSnapshotPath: async (id: string, turn: number, path: string, hunk: number | null) => {
        if (id !== thread.id) {
          throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
        }
        if (path === 'binary.zip') {
          throw new AppError('the diff of turn 2 holds no hunk for binary.zip', {
            statusCode: 409,
            code: 'SNAPSHOT_HUNK_NOT_FOUND',
          })
        }
        reverted.push({ turn, path, hunk })

        return { path, hunk, undo: 5 }
      },
      todos: async (id: string) => {
        if (id !== thread.id) {
          throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
        }

        return todosFixture
      },
      todoItem: async (id: string, itemId: number) => id === thread.id
        ? todosFixture.items.find((item) => item.id === itemId)
        : undefined,
      restoreSnapshot: async (id: string, turn: number, paths?: readonly string[]) => {
        if (id !== thread.id) {
          throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
        }
        if (turn === 9) {
          throw new AppError('there is no snapshot for turn 9', { statusCode: 404, code: 'SNAPSHOT_NOT_FOUND' })
        }
        restores.push({ turn, paths })

        return { files: 3, sha: 'abc123', undo: 4 }
      },
      // The abort itself is durable's; this suite records that the route reached it, and answers 404 like the others.
      stopThread: async (id: string) => {
        if (id !== thread.id) {
          throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
        }
        stopped.push(id)
      },
      // A resume is durable's continue; the route only has to reach it and carry the answer.
      resumeThread: async (id: string) => {
        if (id !== thread.id) {
          throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
        }
        stopped.push(`resumed ${id}`)
      },
    } as unknown as Agent
    const server = buildServer(config, { agent })

    return {
      server: signedIn(server, await install(server, auth)),
      thread,
      threads,
      key,
      pool,
      schema,
      reviewer,
      stranger,
      dividers,
      modes,
      stopped,
      diffed,
      reverted,
      restores,
    }
  }

  describe('thread run settings routes', () => {
    it('keeps the run settings columns nullable and drops the account one', async () => {
      const { server, pool, schema } = await serve()
      try {
        expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(48)
        await expect(
          pool.query(`SELECT model_id, thinking_level FROM ${schema.tables.chatThreads} LIMIT 0`),
        ).resolves.toMatchObject({ rowCount: 0 })
        // 48 dropped it: a conversation no longer names the account that pays for it.
        await expect(pool.query(`SELECT credential_id FROM ${schema.tables.chatThreads} LIMIT 0`)).rejects.toThrow(
          /credential_id/,
        )
      } finally {
        await server.close()
      }
    })

    it('marks API renames as user-authored and clearing as automatic', async () => {
      const { server, thread } = await serve()
      try {
        const renamed = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}`,
          payload: { title: 'Chosen by me' },
        })
        expect(renamed.statusCode).toBe(200)
        expect(renamed.json()).toMatchObject({ title: 'Chosen by me', titleSource: 'user' })

        const cleared = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}`,
          payload: { title: null },
        })
        expect(cleared.statusCode).toBe(200)
        expect(cleared.json()).toMatchObject({ title: null, titleSource: 'auto' })
      } finally {
        await server.close()
      }
    })

    it('sets and clears each override independently', async () => {
      const { server, thread } = await serve()
      try {
        const changed = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/run-settings`,
          payload: { modelId: DEFAULT_MODEL_KEY, thinkingLevel: 'high' },
        })

        expect(changed.statusCode).toBe(200)
        expect(changed.json()).toMatchObject({
          overrides: { modelId: DEFAULT_MODEL_KEY, thinkingLevel: 'high' },
        })

        // Which account pays is the model's route now: the field that used to name one is not part of the body, and
        // the schema that strips unknown properties does not let it through.
        const namedAccount = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/run-settings`,
          payload: { credentialId: 'anything', modelId: null },
        })
        expect(namedAccount.statusCode).toBe(200)
        expect(namedAccount.json<{ overrides: Record<string, unknown> }>().overrides).not.toHaveProperty('credentialId')

        for (const [field, expected] of [
          ['modelId', { modelId: null, thinkingLevel: 'high' }],
          ['thinkingLevel', { modelId: null, thinkingLevel: null }],
        ] as const) {
          const cleared = await server.inject({
            method: 'PATCH',
            url: `/threads/${thread.id}/run-settings`,
            payload: { [field]: null },
          })
          expect(cleared.statusCode).toBe(200)
          expect(cleared.json()).toMatchObject({ overrides: expected })
        }
      } finally {
        await server.close()
      }
    })

    it('switches the conversation to another agent of its project and records one divider', async () => {
      const { server, thread, threads, reviewer, dividers } = await serve()
      try {
        const switched = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/agent`,
          payload: { agentId: reviewer.id },
        })

        expect(switched.statusCode).toBe(200)
        expect(switched.json()).toMatchObject({
          id: thread.id,
          agentId: reviewer.id,
          clearedOverrides: [],
        })
        await expect(threads.find(thread.id)).resolves.toMatchObject({ agentId: reviewer.id })
        expect(dividers).toEqual(['Reviewer'])
      } finally {
        await server.close()
      }
    })

    it('switches a conversation’s permission mode, and answers how many calls it let through', async () => {
      const { server, thread, threads, modes } = await serve()
      try {
        const switched = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/permission-mode`,
          payload: { mode: 'yolo' },
        })

        expect(switched.statusCode).toBe(200)
        // The route carries the whole thread, so the composer's copy is the row, plus what the switch let through.
        expect(switched.json()).toMatchObject({ id: thread.id, permissionMode: 'yolo', autoApproved: 1 })
        await expect(threads.find(thread.id)).resolves.toMatchObject({ permissionMode: 'yolo' })
        expect(modes).toEqual(['yolo'])

        const back = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/permission-mode`,
          payload: { mode: 'ask' },
        })
        expect(back.json()).toMatchObject({ permissionMode: 'ask', autoApproved: 0 })
        expect(modes).toEqual(['yolo', 'ask'])

        // A repeat of the same switch writes no second line.
        const again = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/permission-mode`,
          payload: { mode: 'ask' },
        })
        expect(again.statusCode).toBe(200)
        expect(modes).toEqual(['yolo', 'ask'])
      } finally {
        await server.close()
      }
    })

    it('refuses a permission mode this version does not know, and a thread it does not have', async () => {
      const { server, thread } = await serve()
      try {
        const unknown = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/permission-mode`,
          payload: { mode: 'sometimes' },
        })
        expect(unknown.statusCode).toBe(400)

        const missing = await server.inject({
          method: 'PATCH',
          url: '/threads/00000000-0000-4000-8000-000000000000/permission-mode',
          payload: { mode: 'yolo' },
        })
        expect(missing.statusCode).toBe(404)
      } finally {
        await server.close()
      }
    })

    it('refuses another project’s agent, an unknown agent and a malformed id', async () => {
      const { server, thread, stranger, threads } = await serve()
      try {
        const foreign = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/agent`,
          payload: { agentId: stranger.id },
        })
        expect(foreign.statusCode).toBe(400)
        expect(foreign.json()).toMatchObject({ error: { code: 'AGENT_PROJECT_MISMATCH' } })

        const unknown = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/agent`,
          payload: { agentId: '00000000-0000-4000-8000-000000000000' },
        })
        expect(unknown.statusCode).toBe(404)
        expect(unknown.json()).toMatchObject({ error: { code: 'AGENT_NOT_FOUND' } })

        const malformed = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/agent`,
          payload: { agentId: 'reviewer' },
        })
        expect(malformed.statusCode).toBe(400)

        // Nothing moved: a refused switch is not a partial one.
        await expect(threads.find(thread.id)).resolves.toMatchObject({ agentId: thread.agentId })
      } finally {
        await server.close()
      }
    })

    it('drops an override the project no longer honours and says which', async () => {
      const { server, thread, threads, reviewer } = await serve()
      try {
        // Stored directly: the API refuses this model, which is what a project that changed its mind leaves behind.
        await threads.updateRunSettings(thread.id, { modelId: 'kimi-k3' })

        const switched = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/agent`,
          payload: { agentId: reviewer.id },
        })

        expect(switched.statusCode).toBe(200)
        expect(switched.json()).toMatchObject({
          agentId: reviewer.id,
          overrides: { modelId: null, thinkingLevel: null },
          clearedOverrides: ['modelId'],
        })
      } finally {
        await server.close()
      }
    })

    it('stops the run in flight and answers 404 for a thread it does not have', async () => {
      const { server, thread, stopped } = await serve()
      try {
        const halting = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/stop`,
          payload: {},
        })
        expect(halting.statusCode).toBe(200)
        expect(halting.json()).toEqual({ stopped: true })
        expect(stopped).toEqual([thread.id])

        const missing = await server.inject({
          method: 'POST',
          url: '/threads/00000000-0000-4000-8000-000000000000/stop',
        })
        expect(missing.statusCode).toBe(404)
        expect(missing.json()).toMatchObject({ error: { code: 'THREAD_NOT_FOUND' } })
      } finally {
        await server.close()
      }
    })

    it('resumes a stopped conversation without a new message', async () => {
      const { server, thread, stopped } = await serve()
      try {
        const resumed = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/resume`,
          payload: {},
        })
        expect(resumed.statusCode).toBe(202)
        expect(resumed.json()).toEqual({ resumed: true })
        expect(stopped).toEqual([`resumed ${thread.id}`])

        const missing = await server.inject({
          method: 'POST',
          url: '/threads/00000000-0000-4000-8000-000000000000/resume',
        })
        expect(missing.statusCode).toBe(404)
        expect(missing.json()).toMatchObject({ error: { code: 'THREAD_NOT_FOUND' } })
      } finally {
        await server.close()
      }
    })

    it('serves conversation insights through the response schema', async () => {
      const { server, thread } = await serve()
      try {
        const response = await server.inject({ method: 'GET', url: `/threads/${thread.id}/insights` })

        expect(response.statusCode).toBe(200)
        // Equal, not matching: a response schema that forgot a field would silently drop it here.
        expect(response.json()).toEqual(insightsFixture)
      } finally {
        await server.close()
      }
    })

    it('refuses insights for a thread that does not exist', async () => {
      const { server } = await serve()
      try {
        const response = await server.inject({
          method: 'GET',
          url: '/threads/00000000-0000-4000-8000-000000000000/insights',
        })

        expect(response.statusCode).toBe(404)
        expect(response.json()).toMatchObject({ error: { code: 'THREAD_NOT_FOUND' } })
      } finally {
        await server.close()
      }
    })

    it('returns the full arguments and result for an expanded tool call', async () => {
      const { server, thread } = await serve()
      try {
        const response = await server.inject({
          method: 'GET',
          url: `/threads/${thread.id}/tool-calls/call-full`,
        })

        expect(response.statusCode).toBe(200)
        expect(response.json()).toEqual({
          arguments: '{"path":"README.md"}',
          result: 'the complete result',
        })
      } finally {
        await server.close()
      }
    })

    it('answers a waiting question and distinguishes missing and already-answered calls', async () => {
      const { server, thread } = await serve()
      try {
        const answered = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/questions/call-question/answer`,
          payload: { answer: 'Use the stable channel' },
        })
        expect(answered.statusCode).toBe(200)
        expect(answered.json()).toEqual({ answered: true })

        const duplicate = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/questions/call-question/answer`,
          payload: { answer: 'duplicate' },
        })
        expect(duplicate.statusCode).toBe(409)
        expect(duplicate.json()).toMatchObject({ error: { code: 'QUESTION_ALREADY_ANSWERED' } })

        const missing = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/questions/call-question/answer`,
          payload: { answer: 'missing' },
        })
        expect(missing.statusCode).toBe(404)
        expect(missing.json()).toMatchObject({ error: { code: 'QUESTION_NOT_FOUND' } })
      } finally {
        await server.close()
      }
    })

    it('refuses a model no account offers', async () => {
      const { server, thread, threads } = await serve()
      try {
        const refused = await server.inject({
          method: 'PATCH',
          url: `/threads/${thread.id}/run-settings`,
          payload: { modelId: 'deepseek:retired-model' },
        })
        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'MODEL_UNKNOWN' } })
        await expect(threads.find(thread.id)).resolves.toMatchObject({
          overrides: { modelId: null, thinkingLevel: null },
        })
      } finally {
        await server.close()
      }
    })
  })

  describe('thread todo routes', () => {
    it('serves the conversation’s list with check output, which the stream frame leaves out', async () => {
      const { server, thread } = await serve()
      try {
        const listed = await server.inject({ method: 'GET', url: `/threads/${thread.id}/todos` })

        expect(listed.statusCode).toBe(200)
        expect(listed.json()).toEqual(todosFixture)
        expect(listed.json().items[0].results.erc.output).toBe('3 unconnected pads')
        // The rows the panel reads beside the verdicts: who owns the item, when it ran, and how it ended.
        expect(listed.json().items[0].assignee).toMatchObject({ name: 'Reviewer', status: 'running' })
        expect(listed.json().items[0].startedAt).toBe(1_700_000_000_000)
        expect(listed.json().items[1]).toMatchObject({
          finishedAt: 1_700_000_000_000,
          outcome: 'Everyone agreed on the alternates.',
        })
      } finally {
        await server.close()
      }
    })

    it('serves one item, and a 404 for an item or a thread that is not there', async () => {
      const { server, thread } = await serve()
      try {
        const one = await server.inject({ method: 'GET', url: `/threads/${thread.id}/todos/2` })
        expect(one.statusCode).toBe(200)
        expect(one.json()).toMatchObject({ id: 2, title: 'BOM', status: 'done' })

        const missing = await server.inject({ method: 'GET', url: `/threads/${thread.id}/todos/9` })
        expect(missing.statusCode).toBe(404)
        expect(missing.json()).toMatchObject({ error: { code: 'THREAD_NOT_FOUND' } })

        const noThread = await server.inject({
          method: 'GET',
          url: '/threads/00000000-0000-4000-8000-000000000000/todos',
        })
        expect(noThread.statusCode).toBe(404)
      } finally {
        await server.close()
      }
    })

    it('refuses an item id that is not a positive integer before the list is read', async () => {
      const { server, thread } = await serve()
      try {
        const refused = await server.inject({ method: 'GET', url: `/threads/${thread.id}/todos/two` })
        expect(refused.statusCode).toBe(400)
      } finally {
        await server.close()
      }
    })
  })

  describe('thread snapshot routes', () => {
    it('lists the turns the store holds', async () => {
      const { server, thread } = await serve()
      try {
        const listed = await server.inject({ method: 'GET', url: `/threads/${thread.id}/snapshots` })

        expect(listed.statusCode).toBe(200)
        expect(listed.json()).toEqual({
          snapshots: [{
            sha: 'abc123',
            turn: 2,
            at: '2026-12-02T10:20:00+00:00',
            // The answer entry is how the transcript knows which line the turn's diff belongs under.
            answer: 45,
            diff: { changed: 12, added: 1, deleted: 1 },
          }],
        })
      } finally {
        await server.close()
      }
    })

    it('restores one turn, whole or for the paths it names', async () => {
      const { server, thread, restores } = await serve()
      try {
        const whole = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/2/restore`,
          payload: {},
        })
        expect(whole.statusCode).toBe(200)
        expect(whole.json()).toEqual({ files: 3, sha: 'abc123', undo: 4 })

        const part = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/3/restore`,
          payload: { paths: ['board/placement.kicad_pcb'] },
        })
        expect(part.statusCode).toBe(200)
        expect(restores).toEqual([
          { turn: 2, paths: undefined },
          { turn: 3, paths: ['board/placement.kicad_pcb'] },
        ])
      } finally {
        await server.close()
      }
    })

    it('refuses a turn that is not a positive number before the store is asked', async () => {
      const { server, thread, restores } = await serve()
      try {
        for (const turn of ['0', '-1', 'two']) {
          const refused = await server.inject({
            method: 'POST',
            url: `/threads/${thread.id}/snapshots/${turn}/restore`,
            payload: {},
          })
          expect(refused.statusCode, turn).toBe(400)
        }
        expect(restores).toEqual([])
      } finally {
        await server.close()
      }
    })

    it('carries the changed files of one turn and their hunks', async () => {
      const { server, thread, diffed } = await serve()
      try {
        const diff = await server.inject({ method: 'GET', url: `/threads/${thread.id}/snapshots/2/diff` })

        expect(diff.statusCode).toBe(200)
        expect(diff.json()).toEqual(diffFixture)
        expect(diffed).toEqual([2])
      } finally {
        await server.close()
      }
    })

    it('answers a turn the store does not hold with its own code, and a malformed turn before it is asked', async () => {
      const { server, thread, diffed } = await serve()
      try {
        const missing = await server.inject({ method: 'GET', url: `/threads/${thread.id}/snapshots/9/diff` })
        expect(missing.statusCode).toBe(404)
        expect(missing.json()).toMatchObject({ error: { code: 'SNAPSHOT_NOT_FOUND' } })

        for (const turn of ['0', '-1', 'two']) {
          const refused = await server.inject({ method: 'GET', url: `/threads/${thread.id}/snapshots/${turn}/diff` })
          expect(refused.statusCode, turn).toBe(400)
        }
        // The malformed turns never reached the container.
        expect(diffed).toEqual([])
      } finally {
        await server.close()
      }
    })

    it('reverts one path, or one hunk of it, and names the turn that holds the state before it', async () => {
      const { server, thread, reverted } = await serve()
      try {
        const whole = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/2/revert`,
          payload: { path: 'board/placement.kicad_pcb' },
        })
        expect(whole.statusCode).toBe(200)
        expect(whole.json()).toEqual({ path: 'board/placement.kicad_pcb', hunk: null, undo: 5 })

        const hunk = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/2/revert`,
          payload: { path: 'board/placement.kicad_pcb', hunk: 0 },
        })
        expect(hunk.statusCode).toBe(200)
        expect(hunk.json()).toEqual({ path: 'board/placement.kicad_pcb', hunk: 0, undo: 5 })
        expect(reverted).toEqual([
          { turn: 2, path: 'board/placement.kicad_pcb', hunk: null },
          { turn: 2, path: 'board/placement.kicad_pcb', hunk: 0 },
        ])
      } finally {
        await server.close()
      }
    })

    it('refuses a revert that names no path, or a hunk that is not a count, before the work tree is touched', async () => {
      const { server, thread, reverted } = await serve()
      try {
        const noPath = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/2/revert`,
          payload: {},
        })
        expect(noPath.statusCode).toBe(400)

        const badHunk = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/2/revert`,
          payload: { path: 'board/placement.kicad_pcb', hunk: -1 },
        })
        expect(badHunk.statusCode).toBe(400)
        expect(reverted).toEqual([])
      } finally {
        await server.close()
      }
    })

    it('answers a hunk the diff does not hold with its own code', async () => {
      const { server, thread } = await serve()
      try {
        const refused = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/2/revert`,
          payload: { path: 'binary.zip', hunk: 0 },
        })

        expect(refused.statusCode).toBe(409)
        expect(refused.json()).toMatchObject({ error: { code: 'SNAPSHOT_HUNK_NOT_FOUND' } })
      } finally {
        await server.close()
      }
    })

    it('answers a refusal the store made with its own code, not a 500', async () => {
      const { server, thread } = await serve()
      try {
        const missing = await server.inject({
          method: 'POST',
          url: `/threads/${thread.id}/snapshots/9/restore`,
          payload: {},
        })

        expect(missing.statusCode).toBe(404)
        expect(missing.json()).toMatchObject({ error: { code: 'SNAPSHOT_NOT_FOUND' } })
      } finally {
        await server.close()
      }
    })
  })
}
