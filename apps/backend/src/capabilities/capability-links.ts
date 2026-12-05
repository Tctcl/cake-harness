import type { Pool } from 'pg'

import type { Queryable, Value } from '../storage/postgres/db.js'
import { withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/** What one agent selected. Its MCP servers are the MCP catalog's own link rows, because a grant names an auth too. */
export interface AgentGrants {
  readonly tools: readonly string[]
  readonly skills: readonly string[]
}

/** The three statements one flat link table needs, built once from identifiers this module owns. */
interface LinkSql {
  readonly read: string
  readonly clear: string
  readonly insert: string
}

const linkSql = (table: string, subject: string, reference: string): LinkSql => ({
  read: `SELECT ${reference} AS id FROM ${table} WHERE ${subject} = $1`,
  clear: `DELETE FROM ${table} WHERE ${subject} = $1`,
  insert: `INSERT INTO ${table} (${subject}, ${reference}) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
})

/**
 * The link tables, as one read and one replace per side. A replace is a delete-then-insert inside one transaction, so a
 * caller sends the whole selection rather than a delta and cannot leave the set half-written.
 *
 * The tables are separate rather than one polymorphic table, which is what lets the database refuse a grant of a row
 * that does not exist. The cost is the repetition below: every statement names its own two columns.
 *
 * Grants belong to an agent and to nothing else (K-design §1): a tool, skill or MCP server is reachable because the
 * profile that runs names it, and a project only ever takes things away through its exclusions.
 */
export class CapabilityLinks {
  readonly #pool: Pool
  readonly #sql: {
    readonly agent: {
      readonly tools: LinkSql
      readonly skills: LinkSql
    }
  }

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    const { tables } = schema
    this.#sql = {
      agent: {
        tools: linkSql(tables.agentTools, 'agent_id', 'tool_id'),
        skills: linkSql(tables.agentSkills, 'agent_id', 'skill_id'),
      },
    }
  }

  async readAgent(agentId: string): Promise<AgentGrants> {
    const sql = this.#sql.agent

    return await withTransaction(
      this.#pool,
      async (client) => ({
        tools: await this.#ids(client, sql.tools.read, agentId),
        skills: await this.#ids(client, sql.skills.read, agentId),
      }),
      { readOnly: true },
    )
  }

  /** Replaces an agent's tools and skills. Its MCP grants are replaced through the MCP catalog. */
  async replaceAgent(agentId: string, grants: AgentGrants): Promise<void> {
    const sql = this.#sql.agent

    await withTransaction(this.#pool, async (client) => {
      await this.#replace(client, sql.tools, agentId, grants.tools)
      await this.#replace(client, sql.skills, agentId, grants.skills)
    })
  }

  async #ids(client: Queryable, text: string, subjectId: string): Promise<string[]> {
    const values: Value[] = [subjectId]

    return (await client.query<{ id: string }>(text, values)).rows.map((row) => row.id)
  }

  async #replace(client: Queryable, sql: LinkSql, subjectId: string, references: readonly string[]): Promise<void> {
    await client.query(sql.clear, [subjectId])
    for (const reference of new Set(references)) {
      await client.query(sql.insert, [subjectId, reference])
    }
  }
}
