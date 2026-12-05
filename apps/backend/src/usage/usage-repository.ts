import type { Pool, QueryResultRow } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { AccountSpend, AgentSpend, ModelSpend, UsageCall } from './accounting.js'
import type { BudgetKind, ProjectBudget } from './budget.js'

/** Which project and agent a conversation's calls belong to. */
export interface Attribution {
  readonly projectId: string | null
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

interface AccountRow {
  readonly account_id: string
  readonly provider: string
  readonly label: string
  readonly calls: string
  readonly cost_usd: string | number | null
  readonly estimated_cost_usd: string | number | null
  readonly priced_calls: string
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

const accountSpendOf = (row: AccountRow): AccountSpend => ({
  accountId: row.account_id,
  provider: row.provider,
  label: row.label,
  calls: countOf(row.calls),
  costUsd: countOf(row.cost_usd),
  estimatedCostUsd: countOf(row.estimated_cost_usd),
  pricedCalls: countOf(row.priced_calls),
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
 * The ledger of model calls, and the monthly cap a project may set.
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
      (conversation_id, entry_id, call_index, project_id, agent_id, provider, model,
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
    attribution: `(SELECT t.project_id, t.agent_id FROM ${tables.chatThreads} t
        WHERE t.durable_conversation_id = $1)
      UNION ALL
      (SELECT t.project_id, d.subagent_id FROM ${tables.delegations} d
        JOIN ${tables.chatThreads} t ON t.id = d.parent_thread_id
        WHERE d.child_conversation_id = $1)
      LIMIT 1`,
    project: `SELECT id FROM ${tables.projects} WHERE id = $1 AND owner_id = $2`,
    byModel: `SELECT provider, model, ${spendColumns('')}, ${estimatedColumns('')} FROM ${tables.usageCalls}
      WHERE project_id = $1 AND recorded_at >= $2
      GROUP BY provider, model ORDER BY sum(cost_usd) DESC NULLS LAST, count(*) DESC`,
    byAgent: `SELECT u.agent_id, a.name, ${spendColumns('u')}, ${estimatedColumns('u')}
      FROM ${tables.usageCalls} u
      LEFT JOIN ${tables.agents} a ON a.id = u.agent_id
      WHERE u.project_id = $1 AND u.recorded_at >= $2
      GROUP BY u.agent_id, a.name ORDER BY count(*) DESC`,
    // The account that paid is a column of the ledger; the join adds the label, which an account that was removed no
    // longer has. The owner check is what keeps another install's rows out of this list, and a call whose account is
    // null (removed, or written before the column existed) is not some account's spend.
    byAccount: `SELECT u.account_id, pa.provider, pa.label, ${spendColumns('u')}, ${estimatedColumns('u')}
      FROM ${tables.usageCalls} u
      JOIN ${tables.providerAccounts} pa ON pa.id = u.account_id AND pa.owner_id = $1
      WHERE u.recorded_at >= $2
      GROUP BY u.account_id, pa.provider, pa.label ORDER BY sum(u.cost_usd) DESC NULLS LAST`,
    budget: `SELECT kind, amount FROM ${tables.projectBudgets} WHERE project_id = $1`,
    setBudget: `INSERT INTO ${tables.projectBudgets} (project_id, kind, amount)
      VALUES ($1, $2, $3)
      ON CONFLICT (project_id) DO UPDATE SET kind = EXCLUDED.kind, amount = EXCLUDED.amount, updated_at = now()`,
    clearBudget: `DELETE FROM ${tables.projectBudgets} WHERE project_id = $1`,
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
    const attributed = calls.filter((call) => call.projectId !== null)
    if (attributed.length === 0) return 0

    const values: Value[] = attributed.flatMap((call) => [
      call.conversationId,
      call.entryId,
      call.callIndex,
      call.projectId,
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

  /** Which project and agent a conversation's calls belong to, or `undefined` when nothing owns it. */
  async attributionOf(conversationId: number): Promise<Attribution | undefined> {
    const [row] = await poolRows<{ readonly project_id: string | null; readonly agent_id: string | null }>(
      this.#pool,
      this.#sql.attribution,
      [conversationId],
    )

    return row === undefined ? undefined : { projectId: row.project_id, agentId: row.agent_id }
  }

  /** `undefined` when the project is unknown or belongs to somebody else, which are one answer at this layer. */
  async owned(ownerId: string, projectId: string): Promise<boolean> {
    const [row] = await poolRows<{ readonly id: string }>(this.#pool, this.#sql.project, [projectId, ownerId])

    return row !== undefined
  }

  /** Spend of one project since `since`, split by model and by agent. */
  async spend(
    projectId: string,
    since: Date,
  ): Promise<{ readonly models: readonly ModelSpend[]; readonly agents: readonly AgentSpend[] }> {
    const [models, agents] = await Promise.all([
      poolRows<GroupRow>(this.#pool, this.#sql.byModel, [projectId, since.toISOString()]),
      poolRows<GroupRow>(this.#pool, this.#sql.byAgent, [projectId, since.toISOString()]),
    ])

    return { models: models.map(modelOf), agents: agents.map(agentOf) }
  }

  async budgetOf(projectId: string): Promise<ProjectBudget | null> {
    const [row] = await poolRows<BudgetRow>(this.#pool, this.#sql.budget, [projectId])

    return row === undefined ? null : { kind: row.kind, limit: Number(row.amount) }
  }

  /**
   * What each provider account paid for since `since`, for the screen that lists them. A call whose account was removed
   * keeps its spend under no account rather than under the next one, and another owner's accounts are not counted.
   */
  async accountSpend(ownerId: string, since: Date): Promise<readonly AccountSpend[]> {
    const rows = await poolRows<AccountRow>(this.#pool, this.#sql.byAccount, [ownerId, since.toISOString()])

    return rows.map(accountSpendOf)
  }

  /** `null` clears the cap, which is what a project without one has: no row, no refusal. */
  async setBudget(ownerId: string, projectId: string, budget: ProjectBudget | null): Promise<boolean> {
    return withTransaction(this.#pool, async (client) => {
      const owned = await rowsOf<{ readonly id: string }>(client, this.#sql.project, [projectId, ownerId])
      if (owned.length === 0) return false

      if (budget === null) await client.query(this.#sql.clearBudget, [projectId])
      else await client.query(this.#sql.setBudget, [projectId, budget.kind, budget.limit])

      return true
    })
  }
}
