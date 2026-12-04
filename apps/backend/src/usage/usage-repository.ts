import type { Pool, QueryResultRow } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { AgentSpend, ModelSpend, UsageCall } from './accounting.js'
import type { BudgetKind, WorkspaceBudget } from './budget.js'

/** Which workspace and agent a conversation's calls belong to. */
export interface Attribution {
  readonly workspaceId: string
  readonly agentId: string | null
}

interface GroupRow {
  readonly agent_id?: string | null
  readonly name?: string | null
  readonly provider?: string
  readonly model?: string
  readonly calls: string
  readonly input: string | null
  readonly output: string | null
  readonly cache_read: string | null
  readonly cache_write: string | null
  readonly billed_tokens: string | null
  readonly cost_usd: string | number | null
  readonly priced_calls: string
  readonly estimated_cost_usd?: string | number | null
}

interface BudgetRow {
  readonly kind: BudgetKind
  readonly amount: string
}

const countOf = (value: string | number | null): number => (value === null ? 0 : Number(value))

const agentOf = (row: GroupRow): AgentSpend => ({
  agentId: row.agent_id ?? null,
  name: row.name ?? null,
  ...spendOf(row),
})

const modelOf = (row: GroupRow): ModelSpend => ({
  provider: row.provider ?? '',
  model: row.model ?? '',
  ...spendOf(row),
})

const spendOf = (row: GroupRow): Omit<ModelSpend, 'provider' | 'model'> => ({
  calls: countOf(row.calls),
  input: countOf(row.input),
  output: countOf(row.output),
  cacheRead: countOf(row.cache_read),
  cacheWrite: countOf(row.cache_write),
  billedTokens: countOf(row.billed_tokens),
  costUsd: countOf(row.cost_usd),
  estimatedCostUsd: countOf(row.estimated_cost_usd ?? 0),
  pricedCalls: countOf(row.priced_calls),
})

/**
 * The five sums and two counts every grouped row carries. `table` qualifies a column when a join is involved; the counts
 * stay unqualified because `count(*)` is the rows of the whole group, which is what a call count is.
 */
const spendColumns = (table: string): string => {
  const column = (name: string): string => (table === '' ? name : `${table}.${name}`)

  return `count(*)::text AS calls,
  sum(${column('input')})::text AS input,
  sum(${column('output')})::text AS output,
  sum(${column('cache_read')})::text AS cache_read,
  sum(${column('cache_write')})::text AS cache_write,
  sum(${column('billed_tokens')})::text AS billed_tokens,
  sum(${column('cost_usd')}) AS cost_usd,
  count(${column('cost_usd')})::text AS priced_calls`
}

/** The split a monthly banner names: how much of the spend is an estimate rather than a provider's own bill. */
const estimatedColumns = (table: string): string => {
  const column = (name: string): string => (table === '' ? name : `${table}.${name}`)

  return `sum(CASE WHEN ${column('estimated')} THEN ${column('cost_usd')} ELSE 0 END) AS estimated_cost_usd`
}

/**
 * The ledger of model calls, and the monthly cap a workspace may set.
 *
 * Every statement is built once from the schema's identifiers, so a value never reaches SQL by concatenation. The rows
 * are append-only: a call is written once and read by summing, which is what lets a month's spend be a query rather
 * than a running counter that a crash could leave wrong.
 */
const statements = (schema: PostgresSchema) => {
  const { tables } = schema

  return {
    // A replay (a reopen that re-observes the same commit) must be a no-op, not a second charge. One placeholder row per
    // call, nineteen bound values each; the caller never asks for zero.
    record: (calls: number): string => `INSERT INTO ${tables.usageCalls}
      (conversation_id, entry_id, call_index, workspace_id, agent_id, provider, model,
       input, output, cache_read, cache_write, reasoning, billed_tokens, cost_usd, recorded_at,
       account_id, estimated, failovers, attempts)
      VALUES ${Array.from({ length: calls }, (_, index) => {
        const base = index * 19

        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7},
          $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14},
          $${base + 15}, $${base + 16}, $${base + 17}, $${base + 18}, $${base + 19}::jsonb)`
      }).join(',\n')}
      ON CONFLICT (conversation_id, entry_id, call_index) DO NOTHING`,
    // A thread owns its conversation; a sub agent's child conversation is owned by the delegation that started it.
    attribution: `(SELECT t.workspace_id, t.agent_id FROM ${tables.chatThreads} t
        WHERE t.durable_conversation_id = $1)
      UNION ALL
      (SELECT t.workspace_id, d.subagent_id FROM ${tables.delegations} d
        JOIN ${tables.chatThreads} t ON t.id = d.parent_thread_id
        WHERE d.child_conversation_id = $1)
      LIMIT 1`,
    workspace: `SELECT id FROM ${tables.workspaces} WHERE id = $1 AND owner_id = $2`,
    byModel: `SELECT provider, model, ${spendColumns('')}, ${estimatedColumns('')} FROM ${tables.usageCalls}
      WHERE workspace_id = $1 AND recorded_at >= $2
      GROUP BY provider, model ORDER BY sum(cost_usd) DESC NULLS LAST, count(*) DESC`,
    byAgent: `SELECT u.agent_id, a.name, ${spendColumns('u')}, ${estimatedColumns('u')}
      FROM ${tables.usageCalls} u
      LEFT JOIN ${tables.agents} a ON a.id = u.agent_id
      WHERE u.workspace_id = $1 AND u.recorded_at >= $2
      GROUP BY u.agent_id, a.name ORDER BY count(*) DESC`,
    budget: `SELECT kind, amount FROM ${tables.workspaceBudgets} WHERE workspace_id = $1`,
    setBudget: `INSERT INTO ${tables.workspaceBudgets} (workspace_id, kind, amount)
      VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id) DO UPDATE SET kind = EXCLUDED.kind, amount = EXCLUDED.amount, updated_at = now()`,
    clearBudget: `DELETE FROM ${tables.workspaceBudgets} WHERE workspace_id = $1`,
  }
}

const poolRows = async <R extends QueryResultRow>(
  pool: Pool,
  text: string,
  values: readonly Value[] = [],
): Promise<R[]> => (await pool.query<R>(text, [...values])).rows

export class UsageRepository {
  readonly #pool: Pool
  readonly #sql: ReturnType<typeof statements>

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#sql = statements(schema)
  }

  /**
   * Writes calls that are not in the ledger yet. One row per model call, keyed by the entry that produced it, so the
   * same commit observed twice inserts nothing the second time.
   */
  async record(calls: readonly UsageCall[]): Promise<number> {
    const attributed = calls.filter((call) => call.workspaceId !== null)
    if (attributed.length === 0) return 0

    const values: Value[] = attributed.flatMap((call) => [
      call.conversationId,
      call.entryId,
      call.callIndex,
      call.workspaceId,
      call.agentId,
      call.provider,
      call.model,
      call.input,
      call.output,
      call.cacheRead,
      call.cacheWrite,
      call.reasoning,
      call.billedTokens,
      call.costUsd,
      call.at.toISOString(),
      call.accountId,
      call.estimated,
      call.failovers,
      JSON.stringify(call.attempts),
    ])

    const written = await this.#pool.query(this.#sql.record(attributed.length), values)

    return written.rowCount ?? 0
  }

  /** Which workspace and agent a conversation's calls belong to, or `undefined` when nothing owns it. */
  async attributionOf(conversationId: number): Promise<Attribution | undefined> {
    const [row] = await poolRows<{ readonly workspace_id: string; readonly agent_id: string | null }>(
      this.#pool,
      this.#sql.attribution,
      [conversationId],
    )

    return row === undefined ? undefined : { workspaceId: row.workspace_id, agentId: row.agent_id }
  }

  /** `undefined` when the workspace is unknown or belongs to somebody else, which are one answer at this layer. */
  async owned(ownerId: string, workspaceId: string): Promise<boolean> {
    const [row] = await poolRows<{ readonly id: string }>(this.#pool, this.#sql.workspace, [workspaceId, ownerId])

    return row !== undefined
  }

  /** Spend of one workspace since `since`, split by model and by agent. */
  async spend(
    workspaceId: string,
    since: Date,
  ): Promise<{ readonly models: readonly ModelSpend[]; readonly agents: readonly AgentSpend[] }> {
    const [models, agents] = await Promise.all([
      poolRows<GroupRow>(this.#pool, this.#sql.byModel, [workspaceId, since.toISOString()]),
      poolRows<GroupRow>(this.#pool, this.#sql.byAgent, [workspaceId, since.toISOString()]),
    ])

    return { models: models.map(modelOf), agents: agents.map(agentOf) }
  }

  async budgetOf(workspaceId: string): Promise<WorkspaceBudget | null> {
    const [row] = await poolRows<BudgetRow>(this.#pool, this.#sql.budget, [workspaceId])

    return row === undefined ? null : { kind: row.kind, limit: Number(row.amount) }
  }

  /** `null` clears the cap, which is what a workspace without one has: no row, no refusal. */
  async setBudget(ownerId: string, workspaceId: string, budget: WorkspaceBudget | null): Promise<boolean> {
    return withTransaction(this.#pool, async (client) => {
      const owned = await rowsOf<{ readonly id: string }>(client, this.#sql.workspace, [workspaceId, ownerId])
      if (owned.length === 0) return false

      if (budget === null) await client.query(this.#sql.clearBudget, [workspaceId])
      else await client.query(this.#sql.setBudget, [workspaceId, budget.kind, budget.limit])

      return true
    })
  }
}
