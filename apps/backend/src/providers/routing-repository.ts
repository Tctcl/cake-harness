import type { Pool } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import type { QueryResultRow } from 'pg'

import { withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { AttemptRecord } from './router-models.js'
import type { QuotaObservation, QuotaSource, QuotaWindow } from './quota.js'
import type { ModelRoute, QuotaState, RouteStrategy, RouteTier } from './routing.js'

/** One stored observation, as the router reads it. `modelKey` '' is the account's own window. */
export interface QuotaRow extends QuotaState {
  readonly modelKey: string
  readonly source: QuotaSource
  readonly window: QuotaWindow | null
  readonly observedAt: Date
  readonly detail: string | null
}

/** What the pages need to draw an account's allowance without opening the sheet. */
export interface QuotaView {
  readonly accountId: string
  readonly modelKey: string
  readonly state: QuotaState['state']
  readonly window: QuotaWindow | null
  readonly resetsAt: string | null
  readonly source: QuotaSource
  readonly detail: string | null
}

interface RouteRow {
  readonly model_key: string
  readonly tier: number
  readonly strategy: RouteStrategy
  readonly account_id: string
  readonly position: number
}

interface QuotaDbRow {
  readonly account_id: string
  readonly model_key: string
  readonly state: QuotaState['state']
  readonly window: QuotaWindow | null
  readonly resets_at: Date | null
  readonly source: QuotaSource
  readonly detail: string | null
  readonly observed_at: Date
}

/** The pool answers as a transaction's client does, so the same statements run on either without a second copy. */
const poolRows = async <R extends QueryResultRow>(
  pool: Pool,
  text: string,
  values: readonly Value[] = [],
): Promise<R[]> => (await pool.query<R>(text, [...values])).rows

const statements = (schema: PostgresSchema) => {
  const { tables } = schema

  return {
    tiers: `SELECT t.model_key, t.tier, t.strategy, a.account_id, a.position
      FROM ${tables.modelRouteTiers} t
      LEFT JOIN ${tables.modelRouteAccounts} a ON a.model_key = t.model_key AND a.tier = t.tier
      ORDER BY t.model_key, t.tier, a.position`,
    touchRoute: `INSERT INTO ${tables.modelRoutes} (model_key) VALUES ($1)
      ON CONFLICT (model_key) DO UPDATE SET updated_at = now()`,
    deleteTiers: `DELETE FROM ${tables.modelRouteTiers} WHERE model_key = $1`,
    insertTier: `INSERT INTO ${tables.modelRouteTiers} (model_key, tier, strategy) VALUES ($1, $2, $3)`,
    insertAccount: `INSERT INTO ${tables.modelRouteAccounts} (model_key, tier, account_id, position)
      VALUES ($1, $2, $3, $4)`,
    deleteRoute: `DELETE FROM ${tables.modelRoutes} WHERE model_key = $1`,
    settings: `SELECT model_key, active FROM ${tables.modelSettings}`,
    setActive: `INSERT INTO ${tables.modelSettings} (model_key, active) VALUES ($1, $2)
      ON CONFLICT (model_key) DO UPDATE SET active = EXCLUDED.active, updated_at = now()`,
    quota: `SELECT account_id, model_key, state, "window", resets_at, source, detail, observed_at
      FROM ${tables.accountQuota}`,
    observe: `INSERT INTO ${tables.accountQuota}
      (account_id, model_key, state, "window", resets_at, source, detail, observed_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (account_id, model_key) DO UPDATE SET
        state = EXCLUDED.state,
        "window" = EXCLUDED.window,
        resets_at = EXCLUDED.resets_at,
        source = EXCLUDED.source,
        detail = EXCLUDED.detail,
        observed_at = EXCLUDED.observed_at`,
    failure: `UPDATE ${tables.accountQuota} SET last_error = $3, last_error_at = $4 WHERE account_id = $1 AND model_key = $2`,
    clear: `DELETE FROM ${tables.accountQuota} WHERE account_id = $1 AND model_key = $2`,
  }
}

const toQuota = (row: QuotaDbRow): QuotaRow => ({
  accountId: row.account_id,
  modelKey: row.model_key,
  state: row.state,
  window: row.window,
  resetsAt: row.resets_at,
  source: row.source,
  observedAt: row.observed_at,
  detail: row.detail,
})

/**
 * The stored half of routing: which models are on, how each routes, and what the accounts last reported about their
 * allowance. The pure decisions live in `model-list.ts` and `routing.ts`; this module only reads and writes them.
 */
export class RoutingRepository {
  readonly #pool: Pool
  readonly #sql: ReturnType<typeof statements>
  readonly #accounts: string

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#sql = statements(schema)
    this.#accounts = schema.tables.providerAccounts
  }

  /** Every stored route, keyed by model. A model with no rows routes by the default. */
  async routes(): Promise<ReadonlyMap<string, ModelRoute>> {
    const rows = await poolRows<RouteRow>(this.#pool, this.#sql.tiers)
    const tiers = new Map<string, { strategy: RouteStrategy; accountIds: string[] }[]>()

    for (const row of rows) {
      const list = tiers.get(row.model_key) ?? []
      const existing = list[row.tier]
      if (existing === undefined) {
        // A tier without accounts is a tier whose accounts were removed: it stays, empty, so the user sees what they left.
        list[row.tier] = { strategy: row.strategy, accountIds: row.account_id === null ? [] : [row.account_id] }
        tiers.set(row.model_key, list)
      } else if (row.account_id !== null) {
        existing.accountIds.push(row.account_id)
      }
    }

    return new Map(
      [...tiers.entries()].map(([modelKey, list]) => [
        modelKey,
        {
          modelKey,
          tiers: list.map((entry): RouteTier => ({ strategy: entry.strategy, accountIds: entry.accountIds })),
        },
      ]),
    )
  }

  /** Rewrites one model's route in a single transaction, so a half-saved sheet is never routed by. */
  async replaceRoute(route: ModelRoute): Promise<void> {
    await withTransaction(this.#pool, async (client) => {
      await client.query(this.#sql.touchRoute, [route.modelKey])
      await client.query(this.#sql.deleteTiers, [route.modelKey])

      for (const [tier, entry] of route.tiers.entries()) {
        await client.query(this.#sql.insertTier, [route.modelKey, tier, entry.strategy])
        for (const [position, accountId] of entry.accountIds.entries()) {
          await client.query(this.#sql.insertAccount, [route.modelKey, tier, accountId, position])
        }
      }
    })
  }

  /** "Reset to default" is the absence of rows. */
  async deleteRoute(modelKey: string): Promise<void> {
    await this.#pool.query(this.#sql.deleteRoute, [modelKey])
  }

  /** Which models the user turned off. No row means on, so a model a new account brings arrives usable. */
  async settings(): Promise<ReadonlyMap<string, boolean>> {
    const rows = await poolRows<{ readonly model_key: string; readonly active: boolean }>(this.#pool, this.#sql.settings)

    return new Map(rows.map((row) => [row.model_key, row.active]))
  }

  async setActive(modelKey: string, active: boolean): Promise<void> {
    await this.#pool.query(this.#sql.setActive, [modelKey, active])
  }

  /** Every observation, one row per account and model. */
  async quota(): Promise<readonly QuotaRow[]> {
    const rows = await poolRows<QuotaDbRow>(this.#pool, this.#sql.quota)

    return rows.map(toQuota)
  }

  /** The quota the pages show: one row per account (its own window) and one per metered model. */
  async quotaView(): Promise<readonly QuotaView[]> {
    return (await this.quota()).map((row) => ({
      accountId: row.accountId,
      modelKey: row.modelKey,
      state: row.state,
      window: row.window,
      resetsAt: row.resetsAt?.toISOString() ?? null,
      source: row.source,
      detail: row.detail,
    }))
  }

  async observe(accountId: string, modelKey: string, observation: QuotaObservation, now: Date): Promise<void> {
    const values: Value[] = [
      accountId,
      modelKey,
      observation.state,
      observation.window,
      observation.resetsAt?.toISOString() ?? null,
      observation.source,
      observation.detail,
      now.toISOString(),
    ]

    await this.#pool.query(this.#sql.observe, values)
  }

  /** The error text a refusal carried, kept beside the state so the account can say why it is out. */
  async recordFailure(accountId: string, modelKey: string, detail: string, now: Date): Promise<void> {
    await this.#pool.query(this.#sql.failure, [accountId, modelKey, detail, now.toISOString()])
  }

  /**
   * Drops a stored block. A call that was served is proof the window is open, so a rate limit the provider reported is not
   * left behind for the next session to wait out.
   */
  async clear(accountId: string, modelKey: string): Promise<void> {
    await this.#pool.query(this.#sql.clear, [accountId, modelKey])
  }

  /** How many accounts are connected at all, which decides whether "no account offers this" is the real problem. */
  async accountCount(): Promise<number> {
    const [row] = await poolRows<{ readonly count: string }>(this.#pool, `SELECT count(*)::text AS count FROM ${this.#accounts}`)

    return row === undefined ? 0 : Number(row.count)
  }
}

/** What a call's discarded attempts are, for a test or a log line that does not need the class. */
export type { AttemptRecord }
