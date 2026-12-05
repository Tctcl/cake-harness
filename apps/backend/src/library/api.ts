import type { Pool } from 'pg'

import { AgentRepository } from '../agents/agent-repository.js'
import type { SecretBox } from '../auth/secret-box.js'
import { CapabilityLinks } from '../capabilities/capability-links.js'
import { SkillRepository } from '../capabilities/text-repository.js'
import { ToolRepository } from '../capabilities/tool-repository.js'
import { AppError } from '../errors.js'
import { McpServerAuthRepository } from '../mcp/auth-repository.js'
import type { McpAuthKind } from '../mcp/auth-resolution.js'
import { createMcpCatalog } from '../mcp/catalog.js'
import type { McpTokenKeeper } from '../mcp/oauth-refresh.js'
import { McpServerRepository } from '../mcp/server-repository.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { SubagentRepository } from '../subagents/subagent-repository.js'
import { bundleOf, importableOf } from './bundle.js'
import type { LibraryBundle } from './bundle.js'
import { LibrarySettingsRepository, repoUrlOf } from './settings-repository.js'
import type { LibrarySettings } from './settings-repository.js'
import { createIndexClient } from './index-client.js'
import type { IndexClient } from './index-client.js'
import type { InstallResult } from './install.js'
import { assertInstallable, findItem, installFromIndex, materialise, sourceOfIndexItem, updateInstalled } from './install.js'
import { fetchItemFiles } from './files.js'
import { LibraryInstallsRepository } from './installs-repository.js'
import type { LibraryInstall } from './installs-repository.js'
import type { IndexItem, InstallableKind, LibraryKind, LibraryTrust } from './manifest.js'
import { versionOf } from './manifest.js'
import { createTargets } from './targets.js'
import { readUpdates } from './updates.js'
import type { UpdateProposal } from './updates.js'

/** One card in the browse list: the index's own words, plus what this install already did with it. */
export interface LibraryCard {
  readonly kind: LibraryKind
  readonly name: string
  readonly title: string
  readonly description: string
  readonly tags: readonly string[]
  readonly author: { readonly name: string; readonly url?: string | undefined }
  readonly license: string
  readonly runsCode: boolean
  readonly trust: LibraryTrust
  readonly latest: string
  readonly versions: readonly { readonly version: string; readonly verified: boolean }[]
  readonly source: string
  readonly sourceUrl: string
  /** `null` until the item is installed; the installed version when it is. */
  readonly installedVersion: string | null
}

export interface LibrarySource {
  readonly url: string
  readonly ok: boolean
  readonly items: number
  readonly error: string | null
}

export interface LibraryBrowse {
  readonly items: readonly LibraryCard[]
  readonly sources: readonly LibrarySource[]
  readonly settings: LibrarySettings
}

/** A card with what the item page adds: the README as it is written and the manifest the version ships. */
export interface LibraryDetail extends LibraryCard {
  readonly readme: string | null
  readonly manifest: unknown
  readonly files: readonly string[]
}

export interface InstalledItem {
  readonly install: LibraryInstall
  readonly update: UpdateProposal | null
}

export interface LibraryApi {
  browse(query: { readonly kind?: LibraryKind | undefined; readonly q?: string | undefined }): Promise<LibraryBrowse>
  detail(kind: LibraryKind, name: string): Promise<LibraryDetail>
  install(request: {
    readonly kind: InstallableKind
    readonly name: string
    readonly version?: string | undefined
    readonly confirm?: boolean | undefined
  }): Promise<InstallResult>
  installed(): Promise<readonly InstalledItem[]>
  update(kind: InstallableKind, name: string, confirm: boolean): Promise<InstallResult>
  settings(): Promise<LibrarySettings>
  saveSettings(input: {
    readonly indexPath?: string | undefined
    readonly sources?: readonly string[] | undefined
    readonly firstPartyOnly?: boolean | undefined
  }): Promise<LibrarySettings>
  exportItem(kind: InstallableKind, id: string): Promise<LibraryBundle>
  importBundle(bundle: LibraryBundle, confirm: boolean): Promise<InstallResult>
}

export interface LibraryApiOptions {
  readonly pool: Pool
  readonly schema: PostgresSchema
  readonly ownerId: string
  readonly secrets: SecretBox
  readonly tokenKeeper: McpTokenKeeper
  /** The merged model list, which is what decides whether a manifest's model hint can be honoured here. */
  readonly models: () => Promise<readonly { readonly key: string; readonly name: string }[]>
  readonly config: { readonly indexPath: string; readonly rawBaseUrl: string }
  readonly log: (message: string) => void
  readonly fetch?: typeof globalThis.fetch | undefined
}

const notFound = (what: string): AppError =>
  new AppError(`the ${what} does not exist`, { statusCode: 404, code: `${what.replaceAll(' ', '_').toUpperCase()}_NOT_FOUND` })

const cardOf = (item: IndexItem, source: string, repositoryUrl: string, installedVersion: string | null): LibraryCard => ({
  kind: item.kind,
  name: item.name,
  title: item.title,
  description: item.description,
  tags: item.tags,
  author: item.author,
  license: item.license,
  runsCode: item.runsCode,
  trust: item.trust,
  latest: item.latest,
  versions: item.versions.map((version) => ({ version: version.version, verified: version.verified })),
  source,
  sourceUrl: `${repositoryUrl}/tree/main/${item.versions[0]?.path ?? ''}`,
  installedVersion,
})

/** Case-insensitive search over the words a person would type: the name, the title and the tags. */
const matches = (item: IndexItem, query: string): boolean => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true

  return [item.name, item.title, item.description, ...item.tags].some((value) => value.toLowerCase().includes(needle))
}

export const createLibraryApi = (options: LibraryApiOptions): LibraryApi => {
  const { pool, schema, ownerId, log } = options
  const settings = new LibrarySettingsRepository(pool, schema)
  const installs = new LibraryInstallsRepository(pool, schema)
  const index: IndexClient = createIndexClient({ fetch: options.fetch ?? globalThis.fetch, log })
  const agents = new AgentRepository(pool, schema)
  const subagents = new SubagentRepository(pool, schema, agents)
  const links = new CapabilityLinks(pool, schema)
  const tools = new ToolRepository(pool, schema)
  const skills = new SkillRepository(pool, schema)
  const servers = new McpServerRepository(pool, schema)
  const auths = new McpServerAuthRepository(pool, schema, options.secrets)
  const catalog = createMcpCatalog({
    ownerId,
    servers,
    auths,
    tokenKeeper: options.tokenKeeper,
    readAgent: async (id) => {
      const found = (await agents.find(id)) ?? (await subagents.find(id))

      return found === undefined ? undefined : { name: found.name, archivedAt: found.archivedAt }
    },
  })
  const targets = createTargets({
    pool,
    schema,
    ownerId,
    secrets: options.secrets,
    tokenKeeper: options.tokenKeeper,
    models: options.models,
    localIdOf: async (kind, name) => (await installs.find(kind, name))?.localId,
  })
  const repositoryUrl = repoUrlOf(options.config.rawBaseUrl)
  const files = { fetch: options.fetch ?? globalThis.fetch, baseUrl: options.config.rawBaseUrl, timeoutMs: undefined }

  const context = async () => ({
    ownerId,
    settings: await settings.read(options.config.indexPath),
    index,
    installs,
    targets,
    files,
    log,
    indexPath: options.config.indexPath,
    repositoryUrl,
  })

  /** Which pantry name an installed kind maps to, for granting one item to another. */
  const localNameOf = async (kind: 'skill' | 'mcp', id: string): Promise<string | undefined> =>
    (await installs.ofLocal(kind, id))?.name

  const browse = async (query: { kind?: LibraryKind | undefined; q?: string | undefined }): Promise<LibraryBrowse> => {
    const current = await settings.read(options.config.indexPath)
    const urls = [current.indexPath, ...current.sources]
    const results = await Promise.allSettled(urls.map(async (url) => await index.read(url)))
    const installed = await installs.list()
    const items: LibraryCard[] = []
    const sources: LibrarySource[] = []

    results.forEach((result, position) => {
      const url = urls[position] ?? ''
      if (result.status === 'rejected') {
        const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
        log(`library: ${url} could not be read: ${reason}`)
        sources.push({ url, ok: false, items: 0, error: reason })
        return
      }
      const listed = result.value.items.filter((item) => query.kind === undefined || item.kind === query.kind)
      sources.push({ url, ok: true, items: listed.length, error: null })
      for (const item of listed) {
        if (!matches(item, query.q ?? '')) continue
        if (current.firstPartyOnly && item.trust !== 'first-party') continue
        const install = installed.find((row) => row.kind === item.kind && row.name === item.name && row.source === url)
        items.push(cardOf(item, url, repositoryUrl, install?.version ?? null))
      }
    })

    return { items, sources, settings: current }
  }

  const detail = async (kind: LibraryKind, name: string): Promise<LibraryDetail> => {
    const current = await settings.read(options.config.indexPath)
    const urls = [current.indexPath, ...current.sources]
    for (const url of urls) {
      let listed
      try {
        listed = await index.read(url)
      } catch {
        continue
      }
      const item = listed.items.find((candidate) => candidate.kind === kind && candidate.name === name)
      if (item === undefined) continue
      const install = (await installs.list()).find((row) => row.kind === kind && row.name === name)
      const card = cardOf(item, url, repositoryUrl, install?.version ?? null)
      const version = versionOf(item, item.latest)
      if (version === undefined) return { ...card, readme: null, manifest: null, files: [] }

      // The README and the manifest are only in the folder, not in the index: one fetch of the version's files.
      try {
        const fetched = await fetchItemFiles(files, { commit: version.commit, path: version.path, files: version.files })
        const manifest = fetched.read('cake-item.json')

        return {
          ...card,
          readme: fetched.read('README.md') ?? null,
          manifest: manifest === undefined ? null : (JSON.parse(manifest) as unknown),
          files: fetched.paths(),
        }
      } catch (error) {
        log(`library: the files of ${kind} ${name} could not be read: ${error instanceof Error ? error.message : String(error)}`)

        return { ...card, readme: null, manifest: null, files: [] }
      }
    }

    throw notFound(`library ${kind}`)
  }

  const exportManifest = async (kind: InstallableKind, id: string): Promise<{ manifest: unknown; files: Record<string, string> }> => {
    const version = (await installs.ofLocal(kind, id))?.version ?? '0.0.0'
    if (kind === 'agent' || kind === 'subagent') {
      const profile = kind === 'agent' ? await agents.find(id) : await subagents.find(id)
      if (profile === undefined) throw notFound(kind)
      const grants = await links.readAgent(id)
      const toolNames = (await tools.list(ownerId)).filter((tool) => grants.tools.includes(tool.id)).map((tool) => tool.name)
      const skillNames: string[] = []
      for (const skillId of grants.skills) {
        const pantryName = await localNameOf('skill', skillId)
        if (pantryName !== undefined) skillNames.push(pantryName)
      }
      const mcpNames: string[] = []
      for (const link of await catalog.agentServers(id)) {
        const pantryName = await localNameOf('mcp', link.serverId)
        if (pantryName !== undefined) mcpNames.push(pantryName)
      }
      const instructions = profile.instructions
      const block = {
        instructions: 'AGENT.md',
        description: profile.description,
        ...(profile.modelId === null ? {} : { modelHint: profile.modelId }),
        tools: profile.allowAll ? 'all' : toolNames,
        skills: skillNames,
        mcp: mcpNames,
      }
      const manifest = {
        spec: 1,
        kind,
        name: profile.name,
        title: profile.name,
        version,
        description: profile.description,
        author: { name: 'local' },
        license: 'NOASSERTION',
        tags: [],
        runsCode: false,
        [kind]: block,
      }

      return { manifest, files: { 'AGENT.md': instructions } }
    }

    if (kind === 'skill') {
      const skill = await skills.find(id)
      if (skill === undefined) throw notFound('skill')
      const manifest = {
        spec: 1,
        kind: 'skill',
        name: skill.name,
        title: skill.name,
        version,
        description: skill.description,
        author: { name: 'local' },
        license: 'NOASSERTION',
        tags: [],
        runsCode: true,
        skill: { entry: 'SKILL.md', files: [], requires: { bins: [], env: [], files: [] } },
      }

      return { manifest, files: { 'SKILL.md': skill.body } }
    }

    const server = await servers.find(ownerId, id)
    if (server === undefined) throw notFound('MCP server')
    const methods = (await auths.list(ownerId, id)).map((auth) => authKindToManifest(auth.kind))
    const block = {
      transport: server.transport,
      ...(server.url === null ? {} : { url: server.url }),
      ...(server.command === null ? {} : { command: server.command }),
      args: [...server.args],
      env: Object.keys(server.env).map((name) => ({ name, description: 'declared by the exported server', secret: false })),
      auth: methods.length === 0 ? ['none'] : methods,
    }
    const manifest = {
      spec: 1,
      kind: 'mcp',
      name: server.name,
      title: server.name,
      version,
      description: server.description,
      author: { name: 'local' },
      license: 'NOASSERTION',
      tags: [],
      runsCode: server.transport === 'stdio',
      mcp: block,
    }

    return { manifest, files: {} }
  }

  return {
    browse,
    detail,

    async install(request) {
      return await installFromIndex(await context(), request)
    },

    async installed() {
      const current = await settings.read(options.config.indexPath)
      const proposals = await readUpdates({ index, installs, files, settings: current }).catch((error: unknown) => {
        log(`library: updates could not be read: ${error instanceof Error ? error.message : String(error)}`)

        return [] as UpdateProposal[]
      })

      return (await installs.list()).map((install) => ({
        install,
        update:
          proposals.find((proposal) => proposal.install.kind === install.kind && proposal.install.name === install.name) ?? null,
      }))
    },

    async update(kind, name, confirm) {
      const install = await installs.find(kind, name)
      if (install === undefined) throw notFound(`installed ${kind}`)
      const shared = await context()
      const { item, indexUrl } = await findItem(shared, { kind, name, source: install.source })
      const source = sourceOfIndexItem(item, { indexUrl, repositoryUrl }, item.latest)
      // An update replaces what the library wrote, so it asks the same question an install does.
      assertInstallable(source, shared.settings, confirm)
      const version = versionOf(item, item.latest)
      if (version === undefined) throw notFound(`version of ${kind}`)
      const fetched = await fetchItemFiles(files, { commit: version.commit, path: version.path, files: version.files })

      return await updateInstalled(shared, install, source, fetched)
    },

    settings: async () => await settings.read(options.config.indexPath),

    async saveSettings(input) {
      const current = await settings.read(options.config.indexPath)
      const next = await settings.write({
        indexPath: input.indexPath ?? current.indexPath,
        sources: input.sources ?? current.sources,
        firstPartyOnly: input.firstPartyOnly ?? current.firstPartyOnly,
      })
      index.forget()

      return next
    },

    async exportItem(kind, id) {
      const source = await exportManifest(kind, id)

      return bundleOf({ kind, name: '', description: '', version: '', manifest: source.manifest, files: source.files })
    },

    async importBundle(bundle, confirm) {
      const { source, files: bundleFiles } = importableOf(bundle)
      const shared = await context()
      assertInstallable(source, shared.settings, confirm)

      return await materialise(shared, source, bundleFiles)
    },
  }
}

/** A server's auth row said in the manifest's own terms: anything a bearer header stands in for is a bearer token. */
const authKindToManifest = (kind: McpAuthKind): 'none' | 'bearer' | 'oauth' => {
  if (kind === 'oauth') return 'oauth'
  if (kind === 'none') return 'none'

  return 'bearer'
}
