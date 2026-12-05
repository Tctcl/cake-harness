import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import type { SecretBox } from '../auth/secret-box.js'
import { AppError } from '../errors.js'
import type { Value } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { McpAuthKind, McpAuthLaunch } from './auth-resolution.js'
import type { McpRefreshMaterial } from './oauth-refresh.js'

/**
 * One way of authenticating to one MCP server. The row is the method, not the server: a person may keep a personal OAuth
 * grant and a work API key on the same server, and each agent picks the one its runs spend.
 *
 * The secret and the OAuth material are sealed with the install's `SECRET_KEY` before they are written, so a database
 * dump holds ciphertext. A read over HTTP never returns one; the only reader is the MCP runtime.
 */
export interface McpServerAuth {
  readonly id: string
  readonly serverId: string
  readonly label: string
  readonly kind: McpAuthKind
  /** `key` only: the header the secret is sent in. */
  readonly headerName: string | null
  /** `env` only: the variable a stdio process finds the secret in. */
  readonly envName: string | null
  /** Whether a secret is stored. The value itself is never served. */
  readonly hasSecret: boolean
  /** `oauth` only: what discovery found, so a reconnect does not have to walk it again. */
  readonly oauth: {
    readonly authorizationEndpoint: string | null
    readonly tokenEndpoint: string | null
    readonly registrationEndpoint: string | null
    readonly clientId: string | null
    /** Whether a client secret is stored. The value itself is never served. */
    readonly hasClientSecret: boolean
    readonly resource: string | null
    readonly scopes: readonly string[]
    readonly expiresAt: string | null
  }
  readonly status: 'ok' | 'needs-reauth'
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface McpServerAuthInput {
  readonly label: string
  readonly kind: McpAuthKind
  readonly headerName?: string | null
  readonly envName?: string | null
  /** `oauth` only: a client registered by hand, for a server that offers no dynamic registration. */
  readonly clientId?: string | null
  /** `oauth` only, write-only: the secret of that client, sealed like any other. */
  readonly clientSecret?: string | null
  /** Written only; leaving it out of a patch leaves the stored one alone. */
  readonly secret?: string | null
}

export type McpServerAuthPatch = Partial<McpServerAuthInput>

/** What discovery found and the flow registered, written before the browser leaves for the authorization endpoint. */
export interface McpOauthRegistration {
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly registrationEndpoint: string | null
  readonly clientId: string
  readonly clientSecret: string | null
  readonly resource: string | null
  readonly scopes: readonly string[]
}

export interface McpOauthTokens {
  readonly accessToken: string
  readonly refreshToken: string | null
  readonly expiresAt: Date | null
}

interface McpServerAuthRow {
  readonly id: string
  readonly mcp_server_id: string
  readonly label: string
  readonly kind: McpAuthKind
  readonly header_name: string | null
  readonly env_name: string | null
  readonly secret: string | null
  readonly oauth_authorization_endpoint: string | null
  readonly oauth_token_endpoint: string | null
  readonly oauth_registration_endpoint: string | null
  readonly oauth_client_id: string | null
  readonly oauth_client_secret: string | null
  readonly oauth_resource: string | null
  readonly oauth_scopes: string[]
  readonly oauth_access: string | null
  readonly oauth_refresh: string | null
  readonly oauth_expires_at: Date | null
  readonly status: 'ok' | 'needs-reauth'
  readonly created_at: Date
  readonly updated_at: Date
}

const COLUMNS = `id, mcp_server_id, label, kind, header_name, env_name, secret,
  oauth_authorization_endpoint, oauth_token_endpoint, oauth_registration_endpoint, oauth_client_id,
  oauth_client_secret, oauth_resource, oauth_scopes, oauth_access, oauth_refresh, oauth_expires_at, status,
  created_at, updated_at`

const notFound = (): AppError =>
  new AppError('that auth method does not exist', { statusCode: 404, code: 'MCP_AUTH_NOT_FOUND' })

const NAME_TAKEN = '23505'

const rethrow = (error: unknown): never => {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === NAME_TAKEN) {
    throw new AppError('an auth method with that label already exists on this server', {
      statusCode: 409,
      code: 'NAME_TAKEN',
    })
  }

  throw error instanceof Error ? error : new Error(String(error))
}

const toAuth = (row: McpServerAuthRow): McpServerAuth => ({
  id: row.id,
  serverId: row.mcp_server_id,
  label: row.label,
  kind: row.kind,
  headerName: row.header_name,
  envName: row.env_name,
  hasSecret: row.secret !== null || row.oauth_access !== null,
  oauth: {
    authorizationEndpoint: row.oauth_authorization_endpoint,
    tokenEndpoint: row.oauth_token_endpoint,
    registrationEndpoint: row.oauth_registration_endpoint,
    clientId: row.oauth_client_id,
    hasClientSecret: row.oauth_client_secret !== null,
    resource: row.oauth_resource,
    scopes: row.oauth_scopes,
    expiresAt: row.oauth_expires_at?.toISOString() ?? null,
  },
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

/**
 * Reads and writes `mcp_server_auths`, always in the scope of the server that owns the row: an id from another server is a
 * 404 rather than an edit.
 */
export class McpServerAuthRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema
  readonly #secrets: SecretBox

  constructor(pool: Pool, schema: PostgresSchema, secrets: SecretBox) {
    this.#pool = pool
    this.#schema = schema
    this.#secrets = secrets
  }

  async list(ownerId: string, serverId: string): Promise<McpServerAuth[]> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.mcpServerAuths}
      WHERE owner_id = $1 AND mcp_server_id = $2 ORDER BY label`

    return (await this.#pool.query<McpServerAuthRow>(text, [ownerId, serverId])).rows.map(toAuth)
  }

  async find(ownerId: string, serverId: string, id: string): Promise<McpServerAuth | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.mcpServerAuths}
      WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3`

    return (await this.#pool.query<McpServerAuthRow>(text, [id, serverId, ownerId])).rows.map(toAuth)[0]
  }

  /** One auth method by its own id, for a flow that knows the row but not the server it hangs off. */
  async findAny(ownerId: string, id: string): Promise<McpServerAuth | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.mcpServerAuths} WHERE id = $1 AND owner_id = $2`

    return (await this.#pool.query<McpServerAuthRow>(text, [id, ownerId])).rows.map(toAuth)[0]
  }

  /** The opened form of one row, which is what a launch needs and the only place a stored secret is decrypted. */
  async launch(ownerId: string, serverId: string, id: string): Promise<McpAuthLaunch | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.mcpServerAuths}
      WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3`
    const row = (await this.#pool.query<McpServerAuthRow>(text, [id, serverId, ownerId])).rows[0]
    if (row === undefined) return undefined

    return {
      id: row.id,
      kind: row.kind,
      headerName: row.header_name,
      envName: row.env_name,
      secret: this.#open(row.secret),
      accessToken: this.#open(row.oauth_access),
      expiresAt: row.oauth_expires_at,
      status: row.status,
    }
  }

  async create(ownerId: string, serverId: string, input: McpServerAuthInput): Promise<McpServerAuth> {
    const text = `INSERT INTO ${this.#schema.tables.mcpServerAuths}
      (id, mcp_server_id, owner_id, label, kind, header_name, env_name, secret,
        oauth_client_id, oauth_client_secret)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${COLUMNS}`
    const values: Value[] = [
      randomUUID(),
      serverId,
      ownerId,
      input.label,
      input.kind,
      input.headerName ?? null,
      input.envName ?? null,
      this.#seal(input.secret),
      input.clientId ?? null,
      this.#seal(input.clientSecret),
    ]

    try {
      return toAuth(await this.#one(text, values))
    } catch (error) {
      return rethrow(error)
    }
  }

  async update(
    ownerId: string,
    serverId: string,
    id: string,
    patch: McpServerAuthPatch,
  ): Promise<McpServerAuth> {
    const assignments: string[] = []
    const values: Value[] = [id, serverId, ownerId]
    const bind = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }
    if (patch.label !== undefined) bind('label', patch.label)
    if (patch.kind !== undefined) bind('kind', patch.kind)
    if (patch.headerName !== undefined) bind('header_name', patch.headerName)
    if (patch.envName !== undefined) bind('env_name', patch.envName)
    if (patch.secret !== undefined) bind('secret', this.#seal(patch.secret))
    if (patch.clientId !== undefined) bind('oauth_client_id', patch.clientId)
    if (patch.clientSecret !== undefined) bind('oauth_client_secret', this.#seal(patch.clientSecret))
    if (assignments.length === 0) return await this.#require(ownerId, serverId, id)

    assignments.push('updated_at = now()')
    const text = `UPDATE ${this.#schema.tables.mcpServerAuths} SET ${assignments.join(', ')}
      WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3 RETURNING ${COLUMNS}`

    try {
      return toAuth(await this.#one(text, values))
    } catch (error) {
      return rethrow(error)
    }
  }

  /** Discovery's output plus the registered client, kept so the token exchange needs no second walk of the metadata. */
  async storeRegistration(
    ownerId: string,
    serverId: string,
    id: string,
    registration: McpOauthRegistration,
  ): Promise<void> {
    await this.#require(ownerId, serverId, id)
    const text = `UPDATE ${this.#schema.tables.mcpServerAuths} SET
        oauth_authorization_endpoint = $4, oauth_token_endpoint = $5, oauth_registration_endpoint = $6,
        oauth_client_id = $7, oauth_client_secret = $8, oauth_resource = $9, oauth_scopes = $10,
        updated_at = now()
      WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3`
    await this.#pool.query(text, [
      id,
      serverId,
      ownerId,
      registration.authorizationEndpoint,
      registration.tokenEndpoint,
      registration.registrationEndpoint,
      registration.clientId,
      this.#seal(registration.clientSecret),
      registration.resource,
      [...registration.scopes],
    ])
  }

  /** The token response, sealed, and the row becomes usable: `ok` is what lets a run pick it. */
  async storeTokens(ownerId: string, serverId: string, id: string, tokens: McpOauthTokens): Promise<McpServerAuth> {
    const text = `UPDATE ${this.#schema.tables.mcpServerAuths} SET
        oauth_access = $4, oauth_refresh = $5, oauth_expires_at = $6, status = 'ok', updated_at = now()
      WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3 RETURNING ${COLUMNS}`

    return toAuth(
      await this.#one(text, [
        id,
        serverId,
        ownerId,
        this.#seal(tokens.accessToken),
        this.#seal(tokens.refreshToken),
        tokens.expiresAt === null ? null : tokens.expiresAt.toISOString(),
      ]),
    )
  }

  /** What the token exchange needs that only the row knows: the sealed client secret and the refresh token. */
  async oauthMaterial(
    ownerId: string,
    serverId: string,
    id: string,
  ): Promise<{ readonly clientSecret: string | null; readonly refreshToken: string | null }> {
    const text = `SELECT oauth_client_secret, oauth_refresh FROM ${this.#schema.tables.mcpServerAuths}
      WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3`
    const row = (
      await this.#pool.query<{ oauth_client_secret: string | null; oauth_refresh: string | null }>(text, [
        id,
        serverId,
        ownerId,
      ])
    ).rows[0]
    if (row === undefined) throw notFound()

    return { clientSecret: this.#open(row.oauth_client_secret), refreshToken: this.#open(row.oauth_refresh) }
  }

  /** Everything one refresh needs, opened here: the only reader of a sealed client secret or refresh token. */
  async refreshMaterial(ownerId: string, serverId: string, id: string): Promise<McpRefreshMaterial | undefined> {
    const text = `SELECT kind, status, oauth_access, oauth_refresh, oauth_expires_at, oauth_token_endpoint,
        oauth_client_id, oauth_client_secret, oauth_resource
      FROM ${this.#schema.tables.mcpServerAuths}
      WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3`
    const row = (
      await this.#pool.query<{
        kind: McpAuthKind
        status: 'ok' | 'needs-reauth'
        oauth_access: string | null
        oauth_refresh: string | null
        oauth_expires_at: Date | null
        oauth_token_endpoint: string | null
        oauth_client_id: string | null
        oauth_client_secret: string | null
        oauth_resource: string | null
      }>(text, [id, serverId, ownerId])
    ).rows[0]
    if (row === undefined) return undefined

    return {
      kind: row.kind,
      status: row.status,
      accessToken: this.#open(row.oauth_access),
      refreshToken: this.#open(row.oauth_refresh),
      expiresAt: row.oauth_expires_at,
      tokenEndpoint: row.oauth_token_endpoint,
      clientId: row.oauth_client_id,
      clientSecret: this.#open(row.oauth_client_secret),
      resource: row.oauth_resource,
    }
  }

  async remove(ownerId: string, serverId: string, id: string): Promise<void> {
    await this.#require(ownerId, serverId, id)
    await this.#pool.query(
      `DELETE FROM ${this.#schema.tables.mcpServerAuths} WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3`,
      [id, serverId, ownerId],
    )
  }

  /** Called when a sign-in expired, so the list says so and a run does not keep trying it. */
  async markNeedsReauth(ownerId: string, serverId: string, id: string): Promise<void> {
    await this.#pool.query(
      `UPDATE ${this.#schema.tables.mcpServerAuths} SET status = 'needs-reauth', oauth_access = NULL, updated_at = now()
        WHERE id = $1 AND mcp_server_id = $2 AND owner_id = $3`,
      [id, serverId, ownerId],
    )
  }

  #seal(value: string | null | undefined): string | null {
    return value === undefined || value === null || value === '' ? null : this.#secrets.seal(value)
  }

  #open(value: string | null): string | null {
    return value === null ? null : this.#secrets.open(value)
  }

  async #require(ownerId: string, serverId: string, id: string): Promise<McpServerAuth> {
    const found = await this.find(ownerId, serverId, id)
    if (found === undefined) throw notFound()

    return found
  }

  async #one(text: string, values: readonly Value[]): Promise<McpServerAuthRow> {
    const { rows } = await this.#pool.query<McpServerAuthRow>(text, [...values])
    const row = rows[0]
    if (row === undefined) throw notFound()

    return row
  }
}
