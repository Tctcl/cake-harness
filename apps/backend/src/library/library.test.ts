import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { InjectOptions, LightMyRequestResponse } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import fastify from 'fastify'

import type { Agent } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { CapabilityLinks } from '../capabilities/capability-links.js'
import { SkillRepository } from '../capabilities/text-repository.js'
import { ToolRepository } from '../capabilities/tool-repository.js'
import { loadConfig } from '../config.js'
import { registerErrorHandling } from '../error-handler.js'
import { McpServerAuthRepository } from '../mcp/auth-repository.js'
import { McpServerRepository } from '../mcp/server-repository.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { SubagentRepository } from '../subagents/subagent-repository.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'
import { createLibraryApi } from './api.js'
import type { LibraryApi } from './api.js'
import { libraryRoutes } from '../routes/library.js'

/**
 * The Library over a real database and a real HTTP index: what a person browses, what an install writes, what an update
 * replaces and what a bundle round-trips. The pantry is a local server, because there is no published index yet and the
 * shape — an index JSON plus files addressed by commit — is exactly what the pantry publishes.
 *
 * The routes are exercised through `inject` against the same API, so a route the frontend calls is proven to exist and
 * to reach this code, not just to be registered.
 */
const url = process.env['DATABASE_URL']

const MODELS = [{ key: 'anthropic/claude-model', name: 'Claude Model' }]

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/** The pantry's files, keyed by the path the fetcher asks for: `<commit>/<folder>/<file>`. */
const filesOf = (commit: string, folder: string, texts: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(texts).map(([path, text]) => [`${commit}/${folder}/${path}`, text]))

interface Site {
  readonly indexUrl: string
  readonly extraUrl: string
  readonly rawBaseUrl: string
  /** Replaces what the primary index answers with, which is how an update is staged. */
  readonly publish: (index: unknown) => void
  readonly publishExtra: (index: unknown | undefined) => void
  readonly requests: () => readonly string[]
  readonly close: () => Promise<void>
  /** Stages files the fetcher will ask for, keyed `<commit>/<folder>/<file>`. */
  readonly register: (texts: Readonly<Record<string, string>>) => void
}

const startSite = async (): Promise<Site> => {
  const files = new Map<string, string>()
  let primary: unknown = { spec: 1, generatedAt: '', commit: 'a'.repeat(40), items: [] }
  let extra: unknown | undefined
  const seen: string[] = []
  const register = (texts: Readonly<Record<string, string>>): void => {
    for (const [path, text] of Object.entries(texts)) files.set(path, text)
  }

  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? '/').split('?')[0] ?? '/'
    seen.push(path)
    const answer = (status: number, body: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (path === '/index.json') {
      answer(200, primary)

      return
    }
    if (path === '/extra.json') {
      if (extra === undefined) answer(404, { error: 'not here' })
      else answer(200, extra)

      return
    }
    if (path.startsWith('/pantry/')) {
      const found = files.get(path.slice('/pantry/'.length))
      if (found === undefined) {
        answer(404, { error: 'no such file' })

        return
      }
      answer(200, found)

      return
    }
    answer(404, { error: 'no such route' })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the fixture did not bind a port')
  const base = `http://127.0.0.1:${String(address.port)}`

  return {
    indexUrl: `${base}/index.json`,
    extraUrl: `${base}/extra.json`,
    rawBaseUrl: `${base}/pantry`,
    publish: (index) => {
      primary = index
    },
    publishExtra: (index) => {
      extra = index
    },
    requests: () => [...seen],
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    },
    register,
  }
}

/**
 * One item of the fixture pantry: its `cake-item.json`, the files it ships, and the index entry that names them. The
 * hashes are computed from the same text the server will answer, so the integrity check is a real one.
 */
const stage = (site: Site) => {
  const add = (input: {
    readonly manifest: Record<string, unknown>
    readonly texts: Readonly<Record<string, string>>
    readonly commit: string
    readonly folder: string
    readonly version: string
    readonly verified?: boolean
  }) => {
    const manifestText = JSON.stringify(input.manifest)
    const texts = { 'cake-item.json': manifestText, ...input.texts }
    site.register(filesOf(input.commit, input.folder, texts))

    return {
      version: input.version,
      commit: input.commit,
      path: input.folder,
      files: Object.entries(texts).map(([path, text]) => ({ path, sha256: sha(text) })),
      verified: input.verified ?? false,
    }
  }

  return { add }
}

const envelopeOf = (items: readonly unknown[]): Record<string, unknown> => ({
  spec: 1,
  generatedAt: new Date().toISOString(),
  commit: 'a'.repeat(40),
  items,
})

if (url === undefined) {
  describe.skip('the library (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const pools: ReturnType<typeof createPool>[] = []

  afterAll(async () => {
    await Promise.all(pools.map(async (pool) => await pool.end()))
  })

  const harness = async (options: { readonly models?: readonly { key: string; name: string }[] } = {}) => {
    const site = await startSite()
    const pool = createPool(url, { max: 4 })
    pools.push(pool)
    const schema = createSchema(`lib${run}_${String(caseIndex++)}_`)
    await migrate(pool, schema)
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: url,
      SECRET_KEY: 'a-test-secret-key',
      LIBRARY_INDEX_URL: site.indexUrl,
      LIBRARY_RAW_BASE_URL: site.rawBaseUrl,
    })
    const logs: string[] = []
    const models = options.models ?? MODELS
    const api: LibraryApi = createLibraryApi({
      pool,
      schema,
      ownerId: LOCAL_USER_ID,
      secrets: config.secrets,
      tokenKeeper: { ensure: async () => {}, reauthorize: async () => false },
      models: async () => models,
      config: config.library,
      log: (message) => {
        logs.push(message)
      },
    })
    // Only the Library's own routes: the rest of the server has its own suites, and this one proves these routes exist
    // and reach the API behind them. Registration order is the product's: error handling, then the routes.
    const server = fastify({ logger: false })
    registerErrorHandling(server, { exposeDetails: true, sendIndex: undefined })
    await server.register(libraryRoutes, { agent: { library: api } as unknown as Agent })
    const inject = async (request: InjectOptions): Promise<LightMyRequestResponse> => await server.inject(request)

    return {
      site,
      pool,
      schema,
      api,
      inject,
      logs,
      agents: new AgentRepository(pool, schema),
      subagents: new SubagentRepository(pool, schema, new AgentRepository(pool, schema)),
      skills: new SkillRepository(pool, schema),
      tools: new ToolRepository(pool, schema),
      links: new CapabilityLinks(pool, schema),
      servers: new McpServerRepository(pool, schema),
      auths: new McpServerAuthRepository(pool, schema, config.secrets),
      stage: stage(site),
      installs: async (): Promise<{ kind: string; name: string; version: string; trust: string }[]> =>
        (await api.installed()).map((entry) => ({
          kind: entry.install.kind,
          name: entry.install.name,
          version: entry.install.version,
          trust: entry.install.trust,
        })),
      close: async (): Promise<void> => {
        await server.close()
        await site.close()
      },
    }
  }

  const agentItem = (
    entry: ReturnType<ReturnType<typeof stage>['add']>,
    overrides: { readonly trust?: string; readonly name?: string; readonly changelog?: unknown[] } = {},
  ) => ({
    kind: 'agent',
    name: overrides.name ?? 'build',
    title: 'Build',
    description: 'Builds things',
    tags: ['dev'],
    author: { name: 'Cake' },
    license: 'MIT',
    runsCode: false,
    trust: overrides.trust ?? 'first-party',
    latest: entry.version,
    versions: [entry],
    changelog: overrides.changelog ?? [],
  })

  describe('the library API', () => {
    it('browses the pantry, filters by kind and query, and reports a source it could not read', async () => {
      const { api, site, stage: stageItem, close } = await harness()
      try {
        const agent = stageItem.add({
          commit: 'b'.repeat(40),
          folder: 'agents/build',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.0.0',
            description: 'Builds things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds things', tools: 'all' },
          },
          texts: { 'AGENT.md': 'You build.' },
        })
        const skill = stageItem.add({
          commit: 'b'.repeat(40),
          folder: 'skills/pdf',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'skill',
            name: 'pdf',
            title: 'PDF',
            version: '1.0.0',
            description: 'Reads PDFs',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: true,
            skill: { entry: 'SKILL.md', requires: { bins: ['pdftotext'] } },
          },
          texts: { 'SKILL.md': 'Use pdftotext.' },
        })
        site.publish(
          envelopeOf([
            agentItem(agent),
            { ...agentItem(skill, { trust: 'community' }), kind: 'skill', name: 'pdf', title: 'PDF', runsCode: true },
            {
              ...agentItem(agent),
              kind: 'recipe',
              name: 'starter',
              title: 'Starter',
              trust: 'first-party',
            },
          ]),
        )
        await api.saveSettings({ sources: [`${site.extraUrl}`], firstPartyOnly: false })

        const all = await api.browse({})
        expect(all.items.map((item) => `${item.kind}/${item.name}`).sort()).toEqual([
          'agent/build',
          'recipe/starter',
          'skill/pdf',
        ])
        // The extra source is not there yet: it is reported, and the primary index still answers.
        expect(all.sources.map((source) => source.ok)).toEqual([true, false])

        const agentsOnly = await api.browse({ kind: 'agent' })
        expect(agentsOnly.items.map((item) => item.name)).toEqual(['build'])
        expect(agentsOnly.items[0]).toMatchObject({ trust: 'first-party', runsCode: false, latest: '1.0.0' })

        const searched = await api.browse({ q: 'pdf' })
        expect(searched.items.map((item) => item.name)).toEqual(['pdf'])

        await api.saveSettings({ firstPartyOnly: true })
        const firstParty = await api.browse({})
        expect(firstParty.items.map((item) => item.name).sort()).toEqual(['build', 'starter'])
      } finally {
        await close()
      }
    })

    it('reads one item, with its README rendered from the folder and its manifest', async () => {
      const { api, site, stage: stageItem, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: 'c'.repeat(40),
          folder: 'agents/build',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.0.0',
            description: 'Builds things',
            author: { name: 'Cake', url: 'https://example.com' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds things', tools: ['read'] },
          },
          texts: { 'AGENT.md': 'You build.', 'README.md': '# Build\n\nIt builds.' },
        })
        site.publish(envelopeOf([agentItem(entry)]))
        const detail = await api.detail('agent', 'build')

        expect(detail.readme).toContain('# Build')
        expect([...detail.files].sort()).toEqual(['AGENT.md', 'README.md', 'cake-item.json'])
        expect(detail.manifest).toMatchObject({ kind: 'agent', version: '1.0.0' })
        expect(detail.installedVersion).toBeNull()
      } finally {
        await close()
      }
    })

    it('installs a first-party agent: instructions, tool grants and the model hint the install can honour', async () => {
      const { api, site, stage: stageItem, agents, links, tools, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: 'd'.repeat(40),
          folder: 'agents/build',
          version: '1.2.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.2.0',
            description: 'Builds things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: {
              instructions: 'AGENT.md',
              description: 'Builds things',
              modelHint: 'anthropic/claude-model',
              thinkingHint: 'high',
              tools: ['read', 'grep', 'not_a_tool'],
            },
          },
          texts: { 'AGENT.md': 'You build carefully.' },
        })
        site.publish(envelopeOf([agentItem(entry)]))
        // The catalogue this install actually has: `grep` maps, the other two names do not.
        await tools.sync(LOCAL_USER_ID, [{ name: 'grep', description: 'Search files' }])

        const result = await api.install({ kind: 'agent', name: 'build' })
        expect(result.created.kind).toBe('agent')
        expect(result.trust).toBe('first-party')
        // A grant the install does not have is reported, not silently dropped.
        expect(result.warnings.join('\n')).toContain('tool not_a_tool')

        const profile = await agents.find(result.created.id)
        expect(profile).toMatchObject({
          name: 'build',
          instructions: 'You build carefully.',
          modelId: 'anthropic/claude-model',
          thinkingLevel: 'high',
          projectId: null,
        })
        const grants = await links.readAgent(result.created.id)
        expect(grants.tools).toEqual([(await tools.list(LOCAL_USER_ID)).find((tool) => tool.name === 'grep')?.id])

        expect(await api.installed()).toEqual([
          expect.objectContaining({
            install: expect.objectContaining({ kind: 'agent', name: 'build', version: '1.2.0', commit: 'd'.repeat(40), trust: 'first-party' }),
            update: null,
          }),
        ])
      } finally {
        await close()
      }
    })

    it('ignores a model hint this install cannot run and falls back to the defaults', async () => {
      const { api, site, stage: stageItem, agents, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: 'e'.repeat(40),
          folder: 'agents/build',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.0.0',
            description: 'Builds things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds things', modelHint: 'openai/gpt-nope', tools: 'all' },
          },
          texts: { 'AGENT.md': 'You build.' },
        })
        site.publish(envelopeOf([agentItem(entry)]))
        const result = await api.install({ kind: 'agent', name: 'build' })
        const profile = await agents.find(result.created.id)

        expect(profile?.modelId).toBeNull()
      } finally {
        await close()
      }
    })

    it('installs a sub agent with a model it may run', async () => {
      const { api, site, stage: stageItem, subagents, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: 'f'.repeat(40),
          folder: 'subagents/explore',
          version: '0.1.0',
          manifest: {
            spec: 1,
            kind: 'subagent',
            name: 'explore',
            title: 'Explore',
            version: '0.1.0',
            description: 'Explores',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            subagent: { instructions: 'AGENT.md', description: 'Explores', tools: ['read'], modelHint: 'Claude Model' },
          },
          texts: { 'AGENT.md': 'You explore.' },
        })
        site.publish(
          envelopeOf([
            {
              kind: 'subagent',
              name: 'explore',
              title: 'Explore',
              description: 'Explores',
              tags: [],
              author: { name: 'Cake' },
              license: 'MIT',
              runsCode: false,
              trust: 'first-party',
              latest: '0.1.0',
              versions: [entry],
            },
          ]),
        )
        const result = await api.install({ kind: 'subagent', name: 'explore' })
        const profile = await subagents.find(result.created.id)

        expect(result.created.kind).toBe('subagent')
        expect(profile).toMatchObject({ name: 'explore', instructions: 'You explore.', modelId: 'anthropic/claude-model' })
        expect(profile?.allowedModels).toEqual(['anthropic/claude-model'])
      } finally {
        await close()
      }
    })

    it('installs a skill with its entry file and the scripts it ships, and refuses one that needs confirming', async () => {
      const { api, site, stage: stageItem, skills, close } = await harness()
      try {
        const manifest = {
          spec: 1,
          kind: 'skill',
          name: 'pdf',
          title: 'PDF',
          version: '2.0.0',
          description: 'Reads PDFs',
          author: { name: 'Cake' },
          license: 'MIT',
          runsCode: true,
          skill: { entry: 'SKILL.md', files: ['scripts/extract.sh'], requires: { bins: ['pdftotext'], env: [], files: [] } },
        }
        const entry = stageItem.add({
          commit: '1'.repeat(40),
          folder: 'skills/pdf',
          version: '2.0.0',
          manifest,
          texts: { 'SKILL.md': 'Use pdftotext.', 'scripts/extract.sh': '#!/bin/sh\npdftotext "$1" -' },
        })
        site.publish(
          envelopeOf([
            {
              kind: 'skill',
              name: 'pdf',
              title: 'PDF',
              description: 'Reads PDFs',
              tags: [],
              author: { name: 'Cake' },
              license: 'MIT',
              runsCode: true,
              trust: 'first-party',
              latest: '2.0.0',
              versions: [entry],
            },
          ]),
        )

        // It runs code, so it is not installed before the person says yes.
        await expect(api.install({ kind: 'skill', name: 'pdf' })).rejects.toMatchObject({
          code: 'LIBRARY_CONFIRM_REQUIRED',
        })

        const result = await api.install({ kind: 'skill', name: 'pdf', confirm: true })
        const skill = await skills.find(result.created.id)
        expect(skill?.name).toBe('pdf')
        expect(skill?.body).toContain('Use pdftotext.')
        expect(skill?.body).toContain('## scripts/extract.sh')
        expect(skill?.body).toContain('#!/bin/sh')
        expect(result.warnings.join('\n')).toContain('needs pdftotext')
      } finally {
        await close()
      }
    })

    it('installs an MCP server with the declared auth method, left unconnected', async () => {
      const { api, site, stage: stageItem, servers, auths, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: '2'.repeat(40),
          folder: 'mcp/github',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'mcp',
            name: 'github',
            title: 'GitHub',
            version: '1.0.0',
            description: 'Issues and pull requests',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            mcp: {
              transport: 'http',
              url: 'https://api.githubcopilot.com/mcp',
              env: [{ name: 'GITHUB_TOKEN', description: 'a personal access token', secret: true }],
              auth: ['bearer'],
            },
          },
          texts: {},
        })
        site.publish(
          envelopeOf([
            {
              kind: 'mcp',
              name: 'github',
              title: 'GitHub',
              description: 'Issues and pull requests',
              tags: [],
              author: { name: 'Cake' },
              license: 'MIT',
              runsCode: false,
              trust: 'first-party',
              latest: '1.0.0',
              versions: [entry],
            },
          ]),
        )
        const result = await api.install({ kind: 'mcp', name: 'github' })
        const server = await servers.find(LOCAL_USER_ID, result.created.id)
        expect(server).toMatchObject({ name: 'github', transport: 'http', url: 'https://api.githubcopilot.com/mcp' })
        expect(server?.description).toContain('GITHUB_TOKEN')

        // A bearer token is a secret the database will not store empty, so there is no row yet: the declared method is
        // on the server, and pressing Connect is what supplies the token.
        expect(await auths.list(LOCAL_USER_ID, result.created.id)).toEqual([])
        expect(server?.description).toContain('Declared auth: bearer')
        expect(result.warnings.join('\n')).toContain('auth method bearer is not connected')
      } finally {
        await close()
      }
    })

    it('refuses a community item without a confirmation, and lists a recipe as not installable', async () => {
      const { api, site, stage: stageItem, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: '3'.repeat(40),
          folder: 'agents/social',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'social',
            title: 'Social',
            version: '1.0.0',
            description: 'Posts things',
            author: { name: 'Someone' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Posts things', tools: 'all' },
          },
          texts: { 'AGENT.md': 'You post.' },
        })
        site.publish(
          envelopeOf([
            agentItem(entry, { trust: 'community', name: 'social' }),
            { ...agentItem(entry, { name: 'social' }), kind: 'recipe', name: 'starter', title: 'Starter' },
          ]),
        )

        await expect(api.install({ kind: 'agent', name: 'social' })).rejects.toMatchObject({
          code: 'LIBRARY_CONFIRM_REQUIRED',
        })
        await expect(api.install({ kind: 'agent', name: 'social', confirm: true })).resolves.toMatchObject({
          trust: 'community',
        })
        await expect(api.install({ kind: 'recipe' as never, name: 'starter' })).rejects.toMatchObject({
          code: 'LIBRARY_RECIPE_NOT_INSTALLABLE',
        })
      } finally {
        await close()
      }
    })

    it('aborts when a file does not hash to what the index recorded', async () => {
      const { api, site, stage: stageItem, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: '4'.repeat(40),
          folder: 'agents/build',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.0.0',
            description: 'Builds things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds things', tools: 'all' },
          },
          texts: { 'AGENT.md': 'You build.' },
        })
        // The index says one thing, the server answers another: exactly the case the check exists for.
        site.publish(
          envelopeOf([
            agentItem({
              ...entry,
              files: entry.files.map((file) => (file.path === 'AGENT.md' ? { ...file, sha256: '0'.repeat(64) } : file)),
            }),
          ]),
        )

        await expect(api.install({ kind: 'agent', name: 'build' })).rejects.toMatchObject({
          code: 'LIBRARY_INTEGRITY_FAILED',
        })
        // Nothing was written and nothing was recorded.
        expect(await api.installed()).toEqual([])
      } finally {
        await close()
      }
    })

    it('reports an update with its changelog and what changed, then replaces only the library-owned fields', async () => {
      const { api, site, stage: stageItem, agents, close } = await harness()
      try {
        const first = stageItem.add({
          commit: '5'.repeat(40),
          folder: 'agents/build',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.0.0',
            description: 'Builds things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds things', tools: ['read'] },
          },
          texts: { 'AGENT.md': 'You build.' },
        })
        const second = stageItem.add({
          commit: '6'.repeat(40),
          folder: 'agents/build',
          version: '1.1.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.1.0',
            description: 'Builds more things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds more things', tools: ['read', 'grep'] },
          },
          texts: { 'AGENT.md': 'You build more carefully.' },
        })
        site.publish(
          envelopeOf([
            {
              ...agentItem(first),
              trust: 'verified',
              versions: [{ ...first, verified: true }],
              changelog: [
                { version: '1.1.0', section: '## 1.1.0\n\n- builds more things' },
                { version: '1.0.0', section: '## 1.0.0\n\n- builds things' },
              ],
            },
          ]),
        )
        const installed = await api.install({ kind: 'agent', name: 'build', confirm: true })
        const profile = await agents.find(installed.created.id)
        // A local edit the library does not own: the name was changed by the person.
        await agents.update(installed.created.id, { name: 'My Build' })

        site.publish(
          envelopeOf([
            {
              kind: 'agent',
              name: 'build',
              title: 'Build',
              description: 'Builds more things',
              tags: [],
              author: { name: 'Cake' },
              license: 'MIT',
              runsCode: false,
              trust: 'verified',
              latest: '1.1.0',
              versions: [{ ...first, verified: true }, { ...second, verified: true }],
              changelog: [
                { version: '1.1.0', section: '## 1.1.0\n\n- builds more things' },
                { version: '1.0.0', section: '## 1.0.0\n\n- builds things' },
              ],
            },
          ]),
        )
        // The index is cached for a short while; a settings write is what drops it after the pantry has moved.
        await api.saveSettings({})
        const listed = await api.installed()
        expect(listed[0]?.update).toMatchObject({
          latestVersion: '1.1.0',
          trust: 'verified',
          // Only the section added after the installed version: the 1.0.0 entry is history the card already knows.
          changelog: [{ version: '1.1.0', section: '## 1.1.0\n\n- builds more things' }],
        })
        expect(listed[0]?.update?.changes.join('\n')).toContain('description changed')
        expect(listed[0]?.update?.changes.join('\n')).toContain('tools: added grep')

        // An update is explicit: it asks the same question a fresh install of a non-first-party item asks.
        await expect(api.update('agent', 'build', false)).rejects.toMatchObject({ code: 'LIBRARY_CONFIRM_REQUIRED' })
        const updated = await api.update('agent', 'build', true)
        expect(updated.install.version).toBe('1.1.0')
        const after = await agents.find(installed.created.id)
        expect(after?.instructions).toBe('You build more carefully.')
        // Renameless: the library writes what it owns (description, instructions, grants), not the local name.
        expect(after?.name).toBe('My Build')
        expect(profile?.id).toBe(after?.id)
        expect((await api.installed())[0]?.update).toBeNull()
      } finally {
        await close()
      }
    })

    it('exports a global agent as a bundle and imports it back as a community item', async () => {
      const { api, site, stage: stageItem, agents, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: '7'.repeat(40),
          folder: 'agents/build',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.0.0',
            description: 'Builds things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds things', tools: ['read'] },
          },
          texts: { 'AGENT.md': 'You build.' },
        })
        site.publish(envelopeOf([agentItem(entry)]))
        const installed = await api.install({ kind: 'agent', name: 'build' })

        const bundle = await api.exportItem('agent', installed.created.id)
        expect(bundle).toMatchObject({ spec: 1, manifest: { kind: 'agent', name: 'build', version: '1.0.0' } })
        expect(bundle.files['AGENT.md']).toBe('You build.')

        await expect(api.importBundle(bundle, false)).rejects.toMatchObject({ code: 'LIBRARY_CONFIRM_REQUIRED' })
        const imported = await api.importBundle(bundle, true)
        expect(imported.created.id).not.toBe(installed.created.id)
        expect(imported.trust).toBe('community')
        const profile = await agents.find(imported.created.id)
        expect(profile?.instructions).toBe('You build.')
        expect((await api.installed()).map((row) => row.install.source)).toContain('file')
      } finally {
        await close()
      }
    })

    it('stores the sources and the first-party-only setting, and imports through the route the frontend calls', async () => {
      const { site, inject, close } = await harness()
      try {
        const saved = await inject({
          method: 'PUT',
          url: '/library/settings',
          payload: { sources: [`${site.extraUrl}`], firstPartyOnly: true },
        })
        expect(saved.statusCode).toBe(200)
        expect(saved.json()).toMatchObject({ sources: [`${site.extraUrl}`], firstPartyOnly: true })
        const read = await inject({ method: 'GET', url: '/library/settings' })
        expect(read.json()).toMatchObject({ sources: [`${site.extraUrl}`], firstPartyOnly: true })

        // Every route the settings page calls exists and answers, not just the two above.
        site.publish(envelopeOf([]))
        expect((await inject({ method: 'GET', url: '/library' })).statusCode).toBe(200)
        expect((await inject({ method: 'GET', url: '/library?kind=agent&q=build' })).statusCode).toBe(200)
        expect((await inject({ method: 'GET', url: '/library/installed' })).json()).toEqual({ items: [] })
        expect((await inject({ method: 'GET', url: '/library/items/agent/build' })).statusCode).toBe(404)

        const refused = await inject({ method: 'POST', url: '/library/import', payload: { body: { spec: 1 } } })
        expect(refused.statusCode).toBe(400)

        const importBody = {
          confirm: true,
          body: {
            spec: 1,
            manifest: {
              spec: 1,
              kind: 'agent',
              name: 'bundle',
              title: 'Bundle',
              version: '1.0.0',
              description: 'From a file',
              author: { name: 'Someone' },
              license: 'MIT',
              runsCode: false,
              agent: { instructions: 'AGENT.md', description: 'From a file', tools: 'all' },
            },
            files: { 'AGENT.md': 'You came from a file.' },
          },
        }
        // The setting this page writes is the one the route enforces: a community bundle is refused while it is on.
        const notFirstParty = await inject({ method: 'POST', url: '/library/import', payload: importBody })
        expect(notFirstParty.statusCode).toBe(409)
        expect((notFirstParty.json() as { error: { code: string } }).error.code).toBe('LIBRARY_NOT_FIRST_PARTY')
        await inject({ method: 'PUT', url: '/library/settings', payload: { firstPartyOnly: false } })

        const imported = await inject({ method: 'POST', url: '/library/import', payload: importBody })
        expect(imported.statusCode).toBe(200)
        const exportBody = await inject({
          method: 'GET',
          url: `/library/export/agent/${String((imported.json() as { created: { id: string } }).created.id)}`,
        })
        expect(exportBody.statusCode).toBe(200)
        expect((exportBody.json() as { files: Record<string, string> }).files['AGENT.md']).toBe('You came from a file.')
      } finally {
        await close()
      }
    })

    it('installs through the route the frontend calls, and lists it as installed', async () => {
      const { site, stage: stageItem, inject, close } = await harness()
      try {
        const entry = stageItem.add({
          commit: '8'.repeat(40),
          folder: 'agents/build',
          version: '1.0.0',
          manifest: {
            spec: 1,
            kind: 'agent',
            name: 'build',
            title: 'Build',
            version: '1.0.0',
            description: 'Builds things',
            author: { name: 'Cake' },
            license: 'MIT',
            runsCode: false,
            agent: { instructions: 'AGENT.md', description: 'Builds things', tools: 'all' },
          },
          texts: { 'AGENT.md': 'You build.' },
        })
        site.publish(envelopeOf([agentItem(entry)]))

        const installed = await inject({ method: 'POST', url: '/library/installs', payload: { kind: 'agent', name: 'build' } })
        expect(installed.statusCode).toBe(200)
        expect(installed.json()).toMatchObject({ trust: 'first-party', created: { kind: 'agent' } })

        const listed = await inject({ method: 'GET', url: '/library/installed' })
        expect((listed.json() as { items: { install: { name: string } }[] }).items.map((item) => item.install.name)).toEqual([
          'build',
        ])
      } finally {
        await close()
      }
    })
  })
}
