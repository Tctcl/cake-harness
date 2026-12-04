import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import { AppError } from '../errors.js'
import type { Value } from '../storage/postgres/db.js'
import { withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { McpTransport } from './auth-resolution.js'

/**
 * One MCP server, as its owner described it: how to reach it, never what to authenticate with. The server is owner-level
 * because every container of an install runs the same image and the same `/workspace`, so `cwd` and `env` mean the same
 * thing in each of them; what is per workspace is whether it is enabled (`workspace_mcp_servers`) and per agent which of
 * its auth methods a run uses.
 */
export interface McpServer {
  readonly id: string
  /** The project that owns it; `null` is the owner-wide catalogue every project starts from. */
  readonly projectId: string | null
  readonly name: string
  readonly description: string
  /** An emoji or two, shown in the list. `null` while the name is all there is. */
  readonly icon: string | null
  readonly transport: McpTransport
  /** stdio only: the executable. */
  readonly command: string | null
  readonly args: readonly string[]
  /** stdio only: the directory the process starts in, inside the workspace's container. */
  readonly cwd: string | null
  /** http only: the endpoint. */
  readonly url: string | null
  /** stdio only: literal, non-secret variables. A secret belongs to an auth method. */
  readonly env: Readonly<Record<string, string>>
  readonly archivedAt: Date | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface McpServerInput {
  readonly name: string
  readonly description?: string
  readonly icon?: string | null
  readonly transport: McpTransport
  readonly command?: string | null
  readonly args?: readonly string[]
  readonly cwd?: string | null
  readonly url?: string | null
  readonly env?: Readonly<Record<string, string>>
}

export type McpServerPatch = Partial<McpServerInput>

/** One server a workspace has enabled, and the auth a run uses when the agent did not name one. */
export interface WorkspaceMcpLink {
  readonly workspaceId: string
  readonly serverId: string
  readonly defaultAuthId: string | null
}

/** One server an agent was granted, and the auth its runs use when it named one. */
export interface AgentMcpLink {
  readonly agentId: string
  readonly serverId: string
  readonly authId: string | null
}

/** Who uses a server: every workspace that enables it and every agent that names it. */
export interface McpServerUsage {
  readonly workspaces: readonly { readonly id: string; readonly name: string; readonly defaultAuthId: string | null }[]
  readonly agents: readonly {
    readonly id: string
    readonly name: string
    readonly workspaceId: string
    readonly authId: string | null
  }[]
}

interface McpServerRow {
  readonly id: string
  readonly project_id: string | null
  readonly name: string
  readonly description: string
  readonly icon: string | null
  readonly transport: McpTransport
  readonly command: string | null
  readonly args: string[]
  readonly cwd: string | null
  readonly url: string | null
  readonly env: unknown
  readonly archived_at: Date | null
  readonly created_at: Date
  readonly updated_at: Date
}

const COLUMNS =
  'id, project_id, name, description, icon, transport, command, args, cwd, url, env, archived_at, created_at, updated_at'

/** A jsonb column read back into a string map: anything else in the column was not written by this module. */
const toMapping = (value: unknown): Readonly<Record<string, string>> => {
  if (typeof value !== 'object' || value === null) return {}

  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
}

const toServer = (row: McpServerRow): McpServer => ({
  id: row.id,
  projectId: row.project_id,
  name: row.name,
  description: row.description,
  icon: row.icon,
  transport: row.transport,
  command: row.command,
  args: row.args,
  cwd: row.cwd,
  url: row.url,
  env: toMapping(row.env),
  archivedAt: row.archived_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const visibleClause = (archived: boolean | undefined): string =>
  archived === true ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'

const notFound = (): AppError =>
  new AppError('the MCP server does not exist', { statusCode: 404, code: 'MCP_NOT_FOUND' })

/** The unique index on the name is the one constraint a writer can trip, and it deserves a stable code. */
const NAME_TAKEN = '23505'

const rethrow = (error: unknown): never => {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === NAME_TAKEN) {
    throw new AppError('an MCP server with that name already exists', {
      statusCode: 409,
      code: 'NAME_TAKEN',
    })
  }

  throw error instanceof Error ? error : new Error(String(error))
}

/**
 * Reads and writes `mcp_servers`. Every statement is scoped by owner as well as by id, so an id from another install's
 * owner answers 404 rather than editing a row the caller cannot see.
 */
export class McpServerRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  /**
   * The owner-wide servers by name, unless a project is named: then everything that project may reach, minus `excluded`.
   * A project page and a turn ask the same question of this one method.
   */
  async list(
    ownerId: string,
    options: {
      archived?: boolean | undefined
      projectId?: string | undefined
      excluded?: ReadonlySet<string> | undefined
    } = {},
  ): Promise<McpServer[]> {
    const scope = options.projectId === undefined
      ? 'project_id IS NULL'
      : '(project_id IS NULL OR project_id = $2)'
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.mcpServers}
      WHERE owner_id = $1 AND ${scope} AND ${visibleClause(options.archived)} ORDER BY name`
    const values = options.projectId === undefined ? [ownerId] : [ownerId, options.projectId]
    const rows = (await this.#pool.query<McpServerRow>(text, values)).rows.map(toServer)
    const excluded = options.excluded ?? new Set<string>()

    return rows.filter((row) => row.projectId !== null || !excluded.has(row.id))
  }

  async find(ownerId: string, id: string): Promise<McpServer | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.mcpServers} WHERE id = $1 AND owner_id = $2`

    return (await this.#pool.query<McpServerRow>(text, [id, ownerId])).rows.map(toServer)[0]
  }

  async create(ownerId: string, input: McpServerInput, projectId: string | null = null): Promise<McpServer> {
    const text = `INSERT INTO ${this.#schema.tables.mcpServers}
      (id, owner_id, project_id, name, description, icon, transport, command, args, cwd, url, env)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${COLUMNS}`
    const values: Value[] = [
      randomUUID(),
      ownerId,
      projectId,
      input.name,
      input.description ?? '',
      input.icon ?? null,
      input.transport,
      input.command ?? null,
      [...(input.args ?? [])],
      input.cwd ?? null,
      input.url ?? null,
      JSON.stringify(input.env ?? {}),
    ]

    try {
      return toServer(await this.#one(text, values))
    } catch (error) {
      return rethrow(error)
    }
  }

  async update(ownerId: string, id: string, patch: McpServerPatch): Promise<McpServer> {
    const assignments: string[] = []
    const values: Value[] = [id, ownerId]
    const bind = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }
    if (patch.name !== undefined) bind('name', patch.name)
    if (patch.description !== undefined) bind('description', patch.description)
    if (patch.icon !== undefined) bind('icon', patch.icon)
    if (patch.transport !== undefined) bind('transport', patch.transport)
    if (patch.command !== undefined) bind('command', patch.command)
    if (patch.args !== undefined) bind('args', [...patch.args])
    if (patch.cwd !== undefined) bind('cwd', patch.cwd)
    if (patch.url !== undefined) bind('url', patch.url)
    if (patch.env !== undefined) bind('env', JSON.stringify(patch.env))
    if (assignments.length === 0) return await this.#require(ownerId, id)

    assignments.push('updated_at = now()')
    const text = `UPDATE ${this.#schema.tables.mcpServers} SET ${assignments.join(', ')}
      WHERE id = $1 AND owner_id = $2 RETURNING ${COLUMNS}`

    try {
      return toServer(await this.#one(text, values))
    } catch (error) {
      return rethrow(error)
    }
  }

  async archive(ownerId: string, id: string): Promise<McpServer> {
    const text = `UPDATE ${this.#schema.tables.mcpServers}
      SET archived_at = now(), updated_at = now() WHERE id = $1 AND owner_id = $2 RETURNING ${COLUMNS}`

    return toServer(await this.#one(text, [id, ownerId]))
  }

  async restore(ownerId: string, id: string): Promise<McpServer> {
    const text = `UPDATE ${this.#schema.tables.mcpServers}
      SET archived_at = NULL, updated_at = now() WHERE id = $1 AND owner_id = $2 RETURNING ${COLUMNS}`

    return toServer(await this.#one(text, [id, ownerId]))
  }

  /**
   * Refused while a workspace enables it or an agent names it: the links would disappear with the row, and an agent whose
   * server vanished would run with a config it does not have. Archive is how a server is put away with its links intact.
   */
  async delete(ownerId: string, id: string): Promise<void> {
    if ((await this.find(ownerId, id)) === undefined) throw notFound()
    const linked = `SELECT 1 FROM ${this.#schema.tables.workspaceMcpServers} WHERE mcp_server_id = $1
      UNION ALL SELECT 1 FROM ${this.#schema.tables.agentMcpServers} WHERE mcp_server_id = $1 LIMIT 1`
    if ((await this.#pool.query(linked, [id])).rows.length > 0) {
      throw new AppError('a workspace or an agent still uses this MCP server', {
        statusCode: 409,
        code: 'CAPABILITY_IN_USE',
      })
    }

    await this.#pool.query(`DELETE FROM ${this.#schema.tables.mcpServers} WHERE id = $1 AND owner_id = $2`, [
      id,
      ownerId,
    ])
  }

  /** Every server this workspace enabled, with the auth a run defaults to when the agent named none. */
  async workspaceLinks(workspaceId: string): Promise<WorkspaceMcpLink[]> {
    const text = `SELECT workspace_id, mcp_server_id, default_auth_id FROM ${this.#schema.tables.workspaceMcpServers}
      WHERE workspace_id = $1 ORDER BY mcp_server_id`
    const { rows } = await this.#pool.query<{
      workspace_id: string
      mcp_server_id: string
      default_auth_id: string | null
    }>(text, [workspaceId])

    return rows.map((row) => ({
      workspaceId: row.workspace_id,
      serverId: row.mcp_server_id,
      defaultAuthId: row.default_auth_id,
    }))
  }

  /** Replaces the workspace's enable list in one transaction: a caller sends the whole set, never a delta. */
  async setWorkspaceLinks(
    workspaceId: string,
    links: readonly { serverId: string; defaultAuthId?: string | null | undefined }[],
  ): Promise<void> {
    await withTransaction(this.#pool, async (client) => {
      await client.query(
        `DELETE FROM ${this.#schema.tables.workspaceMcpServers} WHERE workspace_id = $1`,
        [workspaceId],
      )
      for (const link of new Map(links.map((link) => [link.serverId, link])).values()) {
        await client.query(
          `INSERT INTO ${this.#schema.tables.workspaceMcpServers} (workspace_id, mcp_server_id, default_auth_id)
            VALUES ($1, $2, $3)`,
          [workspaceId, link.serverId, link.defaultAuthId ?? null],
        )
      }
    })
  }

  async agentLinks(agentId: string): Promise<AgentMcpLink[]> {
    const text = `SELECT agent_id, mcp_server_id, auth_id FROM ${this.#schema.tables.agentMcpServers}
      WHERE agent_id = $1 ORDER BY mcp_server_id`
    const { rows } = await this.#pool.query<{ agent_id: string; mcp_server_id: string; auth_id: string | null }>(text, [
      agentId,
    ])

    return rows.map((row) => ({ agentId: row.agent_id, serverId: row.mcp_server_id, authId: row.auth_id }))
  }

  async setAgentLinks(
    agentId: string,
    links: readonly { serverId: string; authId?: string | null | undefined }[],
  ): Promise<void> {
    await withTransaction(this.#pool, async (client) => {
      await client.query(`DELETE FROM ${this.#schema.tables.agentMcpServers} WHERE agent_id = $1`, [agentId])
      for (const link of new Map(links.map((link) => [link.serverId, link])).values()) {
        await client.query(
          `INSERT INTO ${this.#schema.tables.agentMcpServers} (agent_id, mcp_server_id, auth_id)
            VALUES ($1, $2, $3)`,
          [agentId, link.serverId, link.authId ?? null],
        )
      }
    })
  }

  /** The "Used by" line of one server: which workspaces enable it, and which agents name it. */
  async usage(serverId: string): Promise<McpServerUsage> {
    const workspaces = await this.#pool.query<{
      id: string
      name: string
      default_auth_id: string | null
    }>(
      `SELECT w.id, w.name, l.default_auth_id FROM ${this.#schema.tables.workspaceMcpServers} l
        JOIN ${this.#schema.tables.workspaces} w ON w.id = l.workspace_id
        WHERE l.mcp_server_id = $1 ORDER BY w.name`,
      [serverId],
    )
    const agents = await this.#pool.query<{
      id: string
      name: string
      workspace_id: string
      auth_id: string | null
    }>(
      `SELECT a.id, a.name, a.workspace_id, l.auth_id FROM ${this.#schema.tables.agentMcpServers} l
        JOIN ${this.#schema.tables.agents} a ON a.id = l.agent_id
        WHERE l.mcp_server_id = $1 ORDER BY a.name`,
      [serverId],
    )

    return {
      workspaces: workspaces.rows.map((row) => ({
        id: row.id,
        name: row.name,
        defaultAuthId: row.default_auth_id,
      })),
      agents: agents.rows.map((row) => ({
        id: row.id,
        name: row.name,
        workspaceId: row.workspace_id,
        authId: row.auth_id,
      })),
    }
  }

  async #require(ownerId: string, id: string): Promise<McpServer> {
    const found = await this.find(ownerId, id)
    if (found === undefined) throw notFound()

    return found
  }

  async #one(text: string, values: readonly Value[]): Promise<McpServerRow> {
    const { rows } = await this.#pool.query<McpServerRow>(text, [...values])
    const row = rows[0]
    if (row === undefined) throw notFound()

    return row
  }
}
