import type { Pool } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { ExclusionKind, ProjectExclusions } from './overrides.js'

/** The three exclusion tables are one shape, so one map names the table and the column each points at. */
interface ExclusionTable {
  readonly table: string
  readonly column: string
  /** The catalog the exclusion points at, where a row that a project owns must not be found. */
  readonly catalog: string
}

/**
 * Reads and writes the four tables a project's own choices live in (K-design §1.3): the three exclusions from the shared
 * catalog, and which of a global MCP server's auth methods its runs default to.
 *
 * Writes are one row at a time rather than a whole-set replace: a project page toggles one line, and a replace would have
 * to send every other line back to be judged again.
 */
export class ProjectOverridesRepository {
  readonly #pool: Pool
  readonly #tables: Readonly<Record<ExclusionKind, ExclusionTable>>
  // Every statement is built once from identifiers this module owns, so no call site composes SQL.
  readonly #sql: {
    readonly excluded: Readonly<Record<ExclusionKind, string>>
    readonly exclude: Readonly<Record<ExclusionKind, string>>
    readonly include: Readonly<Record<ExclusionKind, string>>
    readonly mcpAuths: string
    readonly mcpAuth: string
    readonly clearMcpAuth: string
    readonly setMcpAuth: string
  }

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    const { tables } = schema
    this.#tables = {
      agents: { table: tables.projectAgentExclusions, column: 'agent_id', catalog: tables.agents },
      skills: { table: tables.projectSkillExclusions, column: 'skill_id', catalog: tables.skills },
      mcp: { table: tables.projectMcpExclusions, column: 'mcp_server_id', catalog: tables.mcpServers },
    }
    const excluded = (kind: ExclusionKind): string => {
      const { table, column } = this.#tables[kind]

      return `SELECT ${column} FROM ${table} WHERE project_id = $1`
    }
    // Only a shared row can be excluded: a project-owned one is already only its own, and an unknown id inserts nothing
    // rather than an exclusion that would later hide something nobody meant.
    const exclude = (kind: ExclusionKind): string => {
      const { table, column, catalog } = this.#tables[kind]

      return `INSERT INTO ${table} (project_id, ${column})
        SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM ${catalog} WHERE id = $2 AND project_id IS NULL)
        ON CONFLICT DO NOTHING`
    }
    const include = (kind: ExclusionKind): string => {
      const { table, column } = this.#tables[kind]

      return `DELETE FROM ${table} WHERE project_id = $1 AND ${column} = $2`
    }
    this.#sql = {
      excluded: { agents: excluded('agents'), skills: excluded('skills'), mcp: excluded('mcp') },
      exclude: { agents: exclude('agents'), skills: exclude('skills'), mcp: exclude('mcp') },
      include: { agents: include('agents'), skills: include('skills'), mcp: include('mcp') },
      mcpAuths: `SELECT mcp_server_id, auth_id FROM ${tables.projectMcpAuths} WHERE project_id = $1`,
      mcpAuth: `SELECT auth_id FROM ${tables.projectMcpAuths} WHERE project_id = $1 AND mcp_server_id = $2`,
      clearMcpAuth: `DELETE FROM ${tables.projectMcpAuths} WHERE project_id = $1 AND mcp_server_id = $2`,
      setMcpAuth: `INSERT INTO ${tables.projectMcpAuths} (project_id, mcp_server_id, auth_id)
        VALUES ($1, $2, $3) ON CONFLICT (project_id, mcp_server_id) DO UPDATE SET auth_id = EXCLUDED.auth_id`,
    }
  }

  /** Everything this project excluded: the resolver asks once and filters in memory. */
  async exclusions(projectId: string): Promise<ProjectExclusions> {
    const ids = async (kind: ExclusionKind): Promise<ReadonlySet<string>> => {
      const column = this.#tables[kind].column
      const { rows } = await this.#pool.query<Record<string, string>>(this.#sql.excluded[kind], [projectId])

      return new Set(rows.map((row) => row[column] ?? '').filter((id) => id !== ''))
    }
    const [agents, skills, mcp] = await Promise.all([ids('agents'), ids('skills'), ids('mcp')])

    return { agents, skills, mcp }
  }

  /** Idempotent in both directions: excluding twice and including twice both leave one answer. */
  async setExcluded(kind: ExclusionKind, projectId: string, itemId: string, excluded: boolean): Promise<void> {
    await this.#pool.query(excluded ? this.#sql.exclude[kind] : this.#sql.include[kind], [projectId, itemId])
  }

  /** The auth a project's runs use for each server, by server id. An absent server means the workspace's own default. */
  async mcpAuths(projectId: string): Promise<ReadonlyMap<string, string>> {
    const { rows } = await this.#pool.query<{ mcp_server_id: string; auth_id: string }>(this.#sql.mcpAuths, [projectId])

    return new Map(rows.map((row) => [row.mcp_server_id, row.auth_id]))
  }

  async mcpAuth(projectId: string, serverId: string): Promise<string | undefined> {
    const { rows } = await this.#pool.query<{ auth_id: string }>(this.#sql.mcpAuth, [projectId, serverId])

    return rows[0]?.auth_id
  }

  /** `null` clears the project's choice, leaving the workspace's default to answer again. */
  async setMcpAuth(projectId: string, serverId: string, authId: string | null): Promise<void> {
    if (authId === null) {
      await this.#pool.query(this.#sql.clearMcpAuth, [projectId, serverId])

      return
    }

    const values: Value[] = [projectId, serverId, authId]
    await this.#pool.query(this.#sql.setMcpAuth, values)
  }
}
