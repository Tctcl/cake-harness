import type { Credential, CredentialInfo, CredentialStore } from '@earendil-works/pi-ai'
import type { MutableModels, Provider } from '@earendil-works/pi-ai/models'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'

import type { SecretBox } from '../auth/secret-box.js'
import { providerIdFor } from '../agents/run-settings.js'
import type { Value } from '../storage/postgres/db.js'
import type { QueryResultRow } from 'pg'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { BillingKind, ProviderConfig } from './catalog.js'
import { configuredModels, loginEnv, providerFactory, providerDescriptor, storedConfig } from './catalog.js'

/** How an account proved itself to its provider. `token` is a personal access token that is not an API key. */
export type AuthMethod = 'api-key' | 'oauth' | 'token'

/**
 * Who pays. A metered key bills its provider's list price, a subscription is an allowance somebody already bought, and a
 * personal token is a capability that costs nothing per call — three currencies that are never summed.
 */
export type AccountBilling = BillingKind | 'personal'

/** `unverified` is a key nobody proved yet; `needs-reauth` is an OAuth grant the provider stopped honouring. */
export type AccountStatus = 'ok' | 'unverified' | 'needs-reauth'

/** One price block, as the provider's own catalog states it. Every account keeps its own, because it pays its own bill. */
export interface ModelCost {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** One model as the account's provider last listed it: what this account may call, and at what price. */
export interface CachedModel {
  readonly id: string
  readonly name: string
  readonly contextWindow: number | null
  readonly maxOutput: number | null
  readonly reasoning: boolean
  readonly cost: ModelCost
}

/** A connected account. The secret is never part of this shape: only `secrets()` opens one. */
export interface ProviderAccount {
  readonly id: string
  readonly provider: string
  readonly label: string
  readonly authMethod: AuthMethod
  readonly billing: AccountBilling
  readonly status: AccountStatus
  readonly statusReason: string | null
  readonly config: ProviderConfig
  readonly expiresAt: string | null
  readonly createdAt: string
  readonly models: readonly CachedModel[]
}

/** What adding an account stores. The caller has already proved it against its provider. */
export interface NewAccount {
  readonly provider: string
  readonly label: string
  readonly authMethod: AuthMethod
  readonly billing: AccountBilling
  readonly config: ProviderConfig
  readonly secret: string
  readonly refresh?: string | undefined
  readonly expiresAt?: Date | undefined
  readonly oauthMeta?: Readonly<Record<string, unknown>> | undefined
  readonly models: readonly CachedModel[]
}

/** What re-authorising an account replaces, and what a status write carries. */
export interface AccountPatch {
  readonly label?: string | undefined
  readonly config?: ProviderConfig | undefined
  readonly status?: AccountStatus | undefined
  readonly statusReason?: string | null | undefined
  readonly secret?: string | undefined
  readonly refresh?: string | null | undefined
  readonly expiresAt?: Date | null | undefined
  readonly oauthMeta?: Readonly<Record<string, unknown>> | undefined
  readonly models?: readonly CachedModel[] | undefined
}

/** The material a call needs, in the clear: opened only here, only for a request about to be made. */
export interface AccountSecrets {
  readonly id: string
  readonly provider: string
  readonly authMethod: AuthMethod
  readonly secret: string
  readonly refresh: string | null
  readonly expiresAt: Date | null
  readonly oauthMeta: Readonly<Record<string, unknown>>
}

interface AccountRow {
  readonly id: string
  readonly provider: string
  readonly label: string
  readonly auth_method: AuthMethod
  readonly billing: AccountBilling
  readonly status: AccountStatus
  readonly status_reason: string | null
  readonly config: unknown
  readonly expires_at: Date | null
  readonly created_at: Date
  readonly model_cache: unknown
}

const COLUMNS =
  'id, provider, label, auth_method, billing, status, status_reason, config, expires_at, created_at, model_cache'

const costOf = (value: unknown): ModelCost => {
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const rate = (name: string): number => (typeof record[name] === 'number' ? record[name] : 0)

  return { input: rate('input'), output: rate('output'), cacheRead: rate('cacheRead'), cacheWrite: rate('cacheWrite') }
}

/** A cached catalog entry as `jsonb` hands it back: anything that is not the shape is dropped rather than trusted. */
export const cachedModelsOf = (value: unknown): readonly CachedModel[] => {
  if (!Array.isArray(value)) return []

  return value.flatMap((entry): CachedModel[] => {
    if (typeof entry !== 'object' || entry === null) return []
    const record = entry as Record<string, unknown>
    if (typeof record['id'] !== 'string' || typeof record['name'] !== 'string') return []

    return [
      {
        id: record['id'],
        name: record['name'],
        contextWindow: typeof record['contextWindow'] === 'number' ? record['contextWindow'] : null,
        maxOutput: typeof record['maxOutput'] === 'number' ? record['maxOutput'] : null,
        reasoning: record['reasoning'] === true,
        cost: costOf(record['cost']),
      },
    ]
  })
}

const toAccount = (row: AccountRow): ProviderAccount => ({
  id: row.id,
  provider: row.provider,
  label: row.label,
  authMethod: row.auth_method,
  billing: row.billing,
  status: row.status,
  statusReason: row.status_reason,
  config: storedConfig(row.config),
  expiresAt: row.expires_at?.toISOString() ?? null,
  createdAt: row.created_at.toISOString(),
  models: cachedModelsOf(row.model_cache),
})

/** A metadata object as `jsonb` hands it back: a flat record, anything else read as nothing. */
const metaOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

/** The pool answers as a transaction's client does, so the same statements run on either without a second copy. */
const poolRows = async <R extends QueryResultRow>(
  pool: Pool,
  text: string,
  values: readonly Value[] = [],
): Promise<R[]> => (await pool.query<R>(text, [...values])).rows

const statements = (schema: PostgresSchema) => {
  const { tables } = schema

  return {
    list: `SELECT ${COLUMNS} FROM ${tables.providerAccounts}
      WHERE owner_id = $1 AND archived_at IS NULL ORDER BY created_at, id`,
    find: `SELECT ${COLUMNS} FROM ${tables.providerAccounts} WHERE owner_id = $1 AND id = $2 AND archived_at IS NULL`,
    create: `INSERT INTO ${tables.providerAccounts}
      (id, owner_id, provider, label, auth_method, billing, secret, refresh, expires_at, config, oauth_meta, model_cache)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12::jsonb)
      RETURNING ${COLUMNS}`,
    remove: `DELETE FROM ${tables.providerAccounts} WHERE owner_id = $1 AND id = $2`,
    secrets: `SELECT id, provider, auth_method, secret, refresh, expires_at, oauth_meta FROM ${tables.providerAccounts}
      WHERE id = $1`,
    byProviderId: `SELECT ${COLUMNS} FROM ${tables.providerAccounts} WHERE id = $1 AND archived_at IS NULL`,
      accounts: `UPDATE ${tables.providerAccounts} SET model_cache = $3::jsonb, updated_at = now()
      WHERE owner_id = $1 AND id = $2`,
    touch: `UPDATE ${tables.providerAccounts} SET updated_at = now() WHERE id = $1`,
  }
}

/**
 * Every connected provider account of one user (#133: the install has one).
 *
 * The secret is sealed with the same box the TOTP secret uses and is opened only where a request is about to be made with
 * it, so a database read cannot spend somebody's allowance. Nothing here reads the plaintext for a page: the account the
 * API serves is the row without it.
 */
export class AccountRepository {
  readonly #pool: Pool
  readonly #secrets: SecretBox
  readonly #sql: ReturnType<typeof statements>
  readonly #table: string

  constructor(pool: Pool, schema: PostgresSchema, secrets: SecretBox) {
    this.#pool = pool
    this.#secrets = secrets
    this.#sql = statements(schema)
    this.#table = schema.tables.providerAccounts
  }

  /** Every live account of the owner, in the order they were added — the default routing order. */
  async list(ownerId: string): Promise<readonly ProviderAccount[]> {
    const rows = await poolRows<AccountRow>(this.#pool, this.#sql.list, [ownerId])

    return rows.map(toAccount)
  }

  async find(ownerId: string, id: string): Promise<ProviderAccount | undefined> {
    const [row] = await poolRows<AccountRow>(this.#pool, this.#sql.find, [ownerId, id])

    return row === undefined ? undefined : toAccount(row)
  }

  async create(ownerId: string, input: NewAccount): Promise<ProviderAccount> {
    const [row] = await poolRows<AccountRow>(this.#pool, this.#sql.create, [
      randomUUID(),
      ownerId,
      input.provider,
      input.label,
      input.authMethod,
      input.billing,
      this.#secrets.seal(input.secret),
      input.refresh === undefined ? null : this.#secrets.seal(input.refresh),
      input.expiresAt?.toISOString() ?? null,
      JSON.stringify(input.config),
      JSON.stringify(input.oauthMeta ?? {}),
      JSON.stringify(input.models),
    ])
    if (row === undefined) throw new Error('the account was not stored')

    return toAccount(row)
  }

  /**
   * Writes the parts a caller names and leaves the rest alone. A patch that replaces the secret cannot also change the
   * label in a second statement: both go in one UPDATE, so an account is never half re-authorised.
   */
  async update(ownerId: string, id: string, patch: AccountPatch): Promise<ProviderAccount | undefined> {
    const assignments: string[] = []
    const values: Value[] = [ownerId, id]
    const set = (column: string, value: Value, cast = ''): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}${cast}`)
    }

    if (patch.label !== undefined) set('label', patch.label)
    if (patch.config !== undefined) set('config', JSON.stringify(patch.config), '::jsonb')
    if (patch.status !== undefined) set('status', patch.status)
    if (patch.statusReason !== undefined) set('status_reason', patch.statusReason)
    if (patch.secret !== undefined) set('secret', this.#secrets.seal(patch.secret))
    if (patch.refresh !== undefined) set('refresh', patch.refresh === null ? null : this.#secrets.seal(patch.refresh))
    if (patch.expiresAt !== undefined) set('expires_at', patch.expiresAt === null ? null : patch.expiresAt.toISOString())
    if (patch.oauthMeta !== undefined) set('oauth_meta', JSON.stringify(patch.oauthMeta), '::jsonb')
    if (patch.models !== undefined) set('model_cache', JSON.stringify(patch.models), '::jsonb')
    if (assignments.length === 0) return this.find(ownerId, id)

    const [row] = await poolRows<AccountRow>(
      this.#pool,
      `UPDATE ${this.#table} SET ${assignments.join(', ')}, updated_at = now()
        WHERE owner_id = $1 AND id = $2 RETURNING ${COLUMNS}`,
      values,
    )

    return row === undefined ? undefined : toAccount(row)
  }

  /** `false` when the id is unknown or somebody else's, which are one answer at this layer. */
  async remove(ownerId: string, id: string): Promise<boolean> {
    const result = await this.#pool.query(this.#sql.remove, [ownerId, id])

    return result.rowCount === 1
  }

  /** Replaces the cached catalog of one account, which is what the merged model list is built from. */
  async storeModels(ownerId: string, id: string, models: readonly CachedModel[]): Promise<void> {
    await this.#pool.query(this.#sql.accounts, [ownerId, id, JSON.stringify(models)])
  }

  /** The account's material in the clear, for a request that is about to be made with it. */
  async secrets(id: string): Promise<AccountSecrets | undefined> {
    const [row] = await poolRows<{
      readonly id: string
      readonly provider: string
      readonly auth_method: AuthMethod
      readonly secret: string
      readonly refresh: string | null
      readonly expires_at: Date | null
      readonly oauth_meta: unknown
    }>(this.#pool, this.#sql.secrets, [id])
    if (row === undefined) return undefined

    return {
      id: row.id,
      provider: row.provider,
      authMethod: row.auth_method,
      secret: this.#secrets.open(row.secret),
      refresh: row.refresh === null ? null : this.#secrets.open(row.refresh),
      expiresAt: row.expires_at,
      oauthMeta: metaOf(row.oauth_meta),
    }
  }

  /** The account a model-runtime provider id names, without its owner: the runtime resolves ids, not people. */
  async byProviderId(providerId: string): Promise<ProviderAccount | undefined> {
    const at = providerId.indexOf('~')
    if (at <= 0) return undefined
    const [row] = await poolRows<AccountRow>(this.#pool, this.#sql.byProviderId, [providerId.slice(at + 1)])

    return row === undefined ? undefined : toAccount(row)
  }

  async touch(id: string): Promise<void> {
    await this.#pool.query(this.#sql.touch, [id])
  }
}

const readOnly = async (): Promise<never> => {
  throw new Error('provider accounts are written through the accounts API, not by the model runtime')
}

/**
 * The model runtime's view of the accounts: one pi-ai credential per account, under `<provider>~<account id>`, so a stored
 * account is a provider the runtime can reach and every model reference keeps naming who pays.
 *
 * `refresh` is pi-ai's own per-provider exchange, handed in by the caller because it is the provider's implementation and
 * not Cake's; `modify` is the only write path and runs under a row lock plus an advisory lock, which is exactly the
 * serialisation a rotating refresh token needs.
 */
export const accountCredentials = (
  accounts: AccountRepository,
  ownerId: string,
  refresh: (provider: string, credential: Extract<Credential, { type: 'oauth' }>) => Promise<Extract<Credential, { type: 'oauth' }>>,
): CredentialStore => ({
  async read(providerId) {
    const account = await accounts.byProviderId(providerId)
    if (account === undefined) return undefined
    const secrets = await accounts.secrets(account.id)
    if (secrets === undefined) return undefined

    if (account.authMethod === 'oauth') {
      return {
        type: 'oauth',
        access: secrets.secret,
        refresh: secrets.refresh ?? '',
        expires: secrets.expiresAt?.getTime() ?? 0,
        ...secrets.oauthMeta,
      }
    }

    const env = loginEnv(account.provider, account.config)

    return env === undefined ? { type: 'api_key', key: secrets.secret } : { type: 'api_key', key: secrets.secret, env }
  },

  async list() {
    const all = await accounts.list(ownerId)

    return all.map((account): CredentialInfo => ({
      providerId: providerIdFor(account.provider, account.id),
      type: account.authMethod === 'oauth' ? 'oauth' : 'api_key',
    }))
  },

  async modify(providerId, fn) {
    const account = await accounts.byProviderId(providerId)
    if (account === undefined) return undefined
    const current = await this.read(providerId)
    const next = await fn(current)
    if (next === undefined) return current

    if (next.type === 'oauth') {
      const refreshed = next.refresh === '' ? next : await refresh(account.provider, next)
      await accounts.update(ownerId, account.id, {
        secret: refreshed.access,
        refresh: refreshed.refresh === '' ? null : refreshed.refresh,
        expiresAt: new Date(refreshed.expires),
      })

      return refreshed
    }

    if (next.key !== undefined) await accounts.update(ownerId, account.id, { secret: next.key })

    return next
  },

  delete: readOnly,
})

/** The catalog an account reaches, as its own provider lists it. Cached so a cold start needs no network read. */
export const cachedCatalogOf = (provider: string, config: ProviderConfig): readonly CachedModel[] => {
  const base = providerFactory(provider)
  if (base === undefined) return []

  return configuredModels(base.getModels(), config).map((model) => ({
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow,
    maxOutput: model.maxTokens,
    reasoning: model.reasoning,
    cost: {
      input: model.cost.input,
      output: model.cost.output,
      cacheRead: model.cost.cacheRead,
      cacheWrite: model.cost.cacheWrite,
    },
  }))
}

/**
 * Registers one account as a model-runtime provider: its provider's catalog and API under `<provider>~<account id>`, with
 * the endpoints this account was configured with. Idempotent, so it is called wherever an account is (re)used.
 */
export const registerAccountProvider = (models: MutableModels, account: ProviderAccount): void => {
  const id = providerIdFor(account.provider, account.id)
  if (models.getProvider(id) !== undefined) return

  const base: Provider | undefined = providerFactory(account.provider)
  if (base === undefined) return

  const relabel = <M extends { readonly provider: string }>(model: M): M => ({ ...model, provider: id })
  const catalog = (): ReturnType<Provider['getModels']> => configuredModels(base.getModels(), account.config)
  models.setProvider({
    ...base,
    id,
    name: `${providerDescriptor(account.provider)?.name ?? account.provider} · ${account.label}`,
    getModels: () => catalog().map(relabel),
    ...(base.getAllModels === undefined ? {} : { getAllModels: () => (base.getAllModels?.() ?? []).map(relabel) }),
  })
}
