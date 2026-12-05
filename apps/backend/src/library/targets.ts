import type { Pool } from 'pg'

import { AppError } from '../errors.js'
import { AgentRepository } from '../agents/agent-repository.js'
import type { ThinkingLevel } from '../agents/agent-repository.js'
import type { SecretBox } from '../auth/secret-box.js'
import { CapabilityLinks } from '../capabilities/capability-links.js'
import { SkillRepository } from '../capabilities/text-repository.js'
import { ToolRepository } from '../capabilities/tool-repository.js'
import type { McpAuthKind } from '../mcp/auth-resolution.js'
import { McpServerAuthRepository } from '../mcp/auth-repository.js'
import { createMcpCatalog } from '../mcp/catalog.js'
import type { McpTokenKeeper } from '../mcp/oauth-refresh.js'
import { McpServerRepository } from '../mcp/server-repository.js'
import { SubagentRepository } from '../subagents/subagent-repository.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { InstallableKind } from './manifest.js'

/** The Cake object an item becomes, named by kind so the install never has to switch on it twice. */
export interface CreatedObject {
  readonly kind: InstallableKind
  readonly id: string
}

export interface AgentTarget {
  readonly name: string
  readonly description: string
  readonly instructions: string
  /** `all` is Cake's `allowAll`: the profile holds every tool instead of a list of grants. */
  readonly tools: 'all' | readonly string[]
  /** Pantry names of skills already installed here; one that is not installed is left out by the caller. */
  readonly skills: readonly string[]
  readonly mcp: readonly string[]
  readonly modelHint?: string | undefined
  readonly thinkingHint?: 'off' | 'low' | 'medium' | 'high' | undefined
}

export interface SkillTarget {
  readonly name: string
  readonly description: string
  readonly body: string
}

export interface McpTarget {
  readonly name: string
  readonly description: string
  readonly transport: 'http' | 'stdio'
  readonly url?: string | undefined
  readonly command?: string | undefined
  readonly args: readonly string[]
  readonly env: readonly { readonly name: string; readonly description: string; readonly secret: boolean }[]
  readonly auth: readonly ('none' | 'bearer' | 'oauth')[]
}

/** What an install leaves undone, so the person is told rather than left guessing. */
export interface TargetReport {
  readonly unresolved: readonly string[]
}

export interface LibraryTargets {
  createAgent(kind: 'agent' | 'subagent', target: AgentTarget): Promise<{ readonly created: CreatedObject; readonly report: TargetReport }>
  createSkill(target: SkillTarget): Promise<CreatedObject>
  createMcp(target: McpTarget): Promise<{ readonly created: CreatedObject; readonly report: TargetReport }>
  /** Replace the fields the library owns and leave everything the owner filled in (a token, a project link) alone. */
  updateAgent(kind: 'agent' | 'subagent', id: string, target: AgentTarget): Promise<TargetReport>
  updateSkill(id: string, target: SkillTarget): Promise<void>
  updateMcp(id: string, target: McpTarget): Promise<TargetReport>
}

export interface TargetOptions {
  readonly pool: Pool
  readonly schema: PostgresSchema
  readonly ownerId: string
  readonly secrets: SecretBox
  readonly tokenKeeper: McpTokenKeeper
  /** The models this install offers, read once per install: a hint names one of them or it is ignored. */
  readonly models: () => Promise<readonly { readonly key: string; readonly name: string }[]>
  /** A pantry skill or MCP name already installed here, which is what a grant reference resolves to. */
  readonly localIdOf: (kind: 'skill' | 'mcp', pantryName: string) => Promise<string | undefined>
}

const THINKING: readonly ThinkingLevel[] = ['off', 'low', 'medium', 'high']
/** The auth row a manifest's declared method becomes. `none` needs no row: the resolver already answers it. */
const authKindOf = (method: 'none' | 'bearer' | 'oauth'): McpAuthKind | undefined => {
  if (method === 'none') return undefined

  return method === 'oauth' ? 'oauth' : 'bearer'
}

const labelOf = (method: 'bearer' | 'oauth'): string => (method === 'oauth' ? 'Sign in with OAuth' : 'Bearer token')

/**
 * Turns one item into the Cake object it stands for. Everything here is a mapping, and nothing here decides trust or
 * confirmation: the caller has already refused what should not be installed.
 */
export const createTargets = (options: TargetOptions): LibraryTargets => {
  const { pool, schema, ownerId } = options
  const agents = new AgentRepository(pool, schema)
  const links = new CapabilityLinks(pool, schema)
  const subagents = new SubagentRepository(pool, schema, agents)
  const skills = new SkillRepository(pool, schema)
  const tools = new ToolRepository(pool, schema)
  const servers = new McpServerRepository(pool, schema)
  const auths = new McpServerAuthRepository(pool, schema, options.secrets)
  const catalog = createMcpCatalog({
    ownerId,
    servers,
    auths,
    tokenKeeper: options.tokenKeeper,
    readAgent: async (id) => {
      const agent = await agents.find(id)

      return agent === undefined ? undefined : { name: agent.name, archivedAt: agent.archivedAt }
    },
  })

  /** A hint is honoured only when this install offers the model: a model id nobody here serves would fail every run. */
  const modelFor = async (hint: string | undefined): Promise<string | undefined> => {
    if (hint === undefined) return undefined
    const offered = await options.models()
    const hit = offered.find(
      (model) => model.key === hint || model.name === hint || model.key.endsWith(`/${hint}`),
    )

    return hit?.key
  }

  const toolIds = async (names: 'all' | readonly string[]): Promise<{ ids: string[]; unresolved: string[] }> => {
    if (names === 'all') return { ids: [], unresolved: [] }
    const catalogTools = await tools.list(ownerId)
    const byName = new Map(catalogTools.map((tool) => [tool.name, tool.id]))
    const ids: string[] = []
    const unresolved: string[] = []
    for (const name of names) {
      const id = byName.get(name)
      if (id === undefined) unresolved.push(`tool ${name}`)
      else ids.push(id)
    }

    return { ids, unresolved }
  }

  /** A reference to another pantry item resolves only to what is installed here: the library never installs a tree. */
  const grantIds = async (kind: 'skill' | 'mcp', names: readonly string[]): Promise<{ ids: string[]; unresolved: string[] }> => {
    const ids: string[] = []
    const unresolved: string[] = []
    for (const name of names) {
      const id = await options.localIdOf(kind, name)
      if (id === undefined) unresolved.push(`${kind} ${name}`)
      else ids.push(id)
    }

    return { ids, unresolved }
  }

  return {
    async createAgent(kind, target) {
      const [modelId, grants, skillGrants, mcpGrants] = await Promise.all([
        modelFor(target.modelHint),
        toolIds(target.tools),
        grantIds('skill', target.skills),
        grantIds('mcp', target.mcp),
      ])
      const thinkingLevel = target.thinkingHint !== undefined && THINKING.some((level) => level === target.thinkingHint)
        ? target.thinkingHint
        : undefined
      const input = {
        name: target.name,
        description: target.description,
        instructions: target.instructions,
        allowAll: target.tools === 'all',
        ...(modelId === undefined ? {} : { modelId }),
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      }
      // A sub agent is its own table, because what makes one a sub agent is who may delegate to it, and it must name a
      // model it may use: the hint when this install serves it, otherwise the first model it does serve.
      let profile: { readonly id: string }
      if (kind === 'subagent') {
        const model = input.modelId ?? (await options.models())[0]?.key
        if (model === undefined) {
          throw new AppError('a sub agent needs a model, and this install has no provider account to serve one', {
            statusCode: 409,
            code: 'LIBRARY_NO_MODEL',
          })
        }
        profile = await subagents.createGlobal(ownerId, { ...input, modelId: model, allowedModels: [model] })
      } else {
        profile = await agents.createGlobal(ownerId, input)
      }
      await links.replaceAgent(profile.id, { tools: grants.ids, skills: skillGrants.ids })
      if (mcpGrants.ids.length > 0) {
        // No auth is chosen: the server's own method is the one a run resolves, which is the one the manifest declares.
        await catalog.setAgentServers(profile.id, mcpGrants.ids.map((serverId) => ({ serverId })))
      }

      return {
        created: { kind, id: profile.id },
        report: { unresolved: [...grants.unresolved, ...skillGrants.unresolved, ...mcpGrants.unresolved] },
      }
    },

    async createSkill(target) {
      const skill = await skills.create(ownerId, {
        name: target.name,
        description: target.description,
        body: target.body,
      })

      return { kind: 'skill', id: skill.id }
    },

    async createMcp(target) {
      // The variables a person must supply are part of what the server needs, and the server row is the only place the
      // settings page shows them: the auth row carries the secret, so the names go in the description.
      const declared = target.auth.length === 0 ? '' : ` Declared auth: ${target.auth.join(' or ')}.`
      const required = target.env.length === 0
        ? ''
        : ` Required variables: ${target.env.map((variable) => `${variable.name}${variable.secret ? ' (secret)' : ''} — ${variable.description}`).join('; ')}.`
      const server = await servers.create(ownerId, {
        name: target.name,
        description: `${target.description}${declared}${required}`,
        transport: target.transport,
        ...(target.url === undefined ? {} : { url: target.url }),
        ...(target.command === undefined ? {} : { command: target.command }),
        args: target.args,
      })
      const unresolved: string[] = []
      for (const method of target.auth) {
        const kind = authKindOf(method)
        if (kind === undefined) continue
        if (kind === 'oauth') {
          // OAuth is storable without a secret, and the row is what the sign-in flow fills in when the user connects.
          await auths.create(ownerId, server.id, { label: labelOf('oauth'), kind })
          continue
        }
        // A token is a secret the database refuses to store empty, so there is no row to create yet: the declared
        // method is recorded on the server, and pressing Connect in Settings → MCP is what supplies the token.
        unresolved.push(`auth method ${method} is not connected`)
      }

      return { created: { kind: 'mcp', id: server.id }, report: { unresolved } }
    },

    async updateAgent(kind, id, target) {
      const [modelId, grants, skillGrants, mcpGrants] = await Promise.all([
        modelFor(target.modelHint),
        toolIds(target.tools),
        grantIds('skill', target.skills),
        grantIds('mcp', target.mcp),
      ])
      const patch = {
        description: target.description,
        instructions: target.instructions,
        allowAll: target.tools === 'all',
        ...(modelId === undefined ? {} : { modelId }),
        ...(target.thinkingHint === undefined ? {} : { thinkingLevel: target.thinkingHint }),
      }
      if (kind === 'subagent') await subagents.update(id, patch)
      else await agents.update(id, patch)
      await links.replaceAgent(id, { tools: grants.ids, skills: skillGrants.ids })
      if (mcpGrants.ids.length > 0) {
        await catalog.setAgentServers(id, mcpGrants.ids.map((serverId) => ({ serverId })))
      }

      return { unresolved: [...grants.unresolved, ...skillGrants.unresolved, ...mcpGrants.unresolved] }
    },

    async updateSkill(id, target) {
      await skills.update(id, {
        description: target.description,
        body: target.body,
      })
    },

    async updateMcp(id, target) {
      const declared = target.auth.length === 0 ? '' : ` Declared auth: ${target.auth.join(' or ')}.`
      const required = target.env.length === 0
        ? ''
        : ` Required variables: ${target.env.map((variable) => `${variable.name}${variable.secret ? ' (secret)' : ''} — ${variable.description}`).join('; ')}.`
      await servers.update(ownerId, id, {
        description: `${target.description}${declared}${required}`,
        transport: target.transport,
        url: target.url ?? null,
        command: target.command ?? null,
        args: target.args,
      })

      return { unresolved: target.auth.slice(1).filter((extra) => extra !== 'none').map((extra) => `additional auth method ${extra}`) }
    },
  }
}
