import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import type { SecretBox } from '../auth/secret-box.js'
import { AppError } from '../errors.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { MCP_OAUTH_FLOW_MS } from './oauth.js'

/** A sign-in in flight: which auth row it will complete, the redirect it must come back to, and its sealed verifier. */
export interface McpOauthFlow {
  readonly id: string
  readonly authId: string
  readonly redirectUri: string
  readonly verifier: string
}

interface FlowRow {
  readonly id: string
  readonly auth_id: string
  readonly redirect_uri: string
  readonly verifier: string
}

/**
 * `mcp_oauth_flows` holds what must survive the trip to the authorization server and back. One use: a consuming read
 * deletes the row, so a replayed callback finds nothing. The verifier is sealed with the install's key, so a database
 * read alone cannot finish someone's sign-in, and expired rows are swept when a new one is written and at boot.
 */
export class McpOauthFlowRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema
  readonly #secrets: SecretBox

  constructor(pool: Pool, schema: PostgresSchema, secrets: SecretBox) {
    this.#pool = pool
    this.#schema = schema
    this.#secrets = secrets
  }

  async start(input: {
    readonly ownerId: string
    readonly authId: string
    readonly state: string
    readonly verifier: string
    readonly redirectUri: string
  }): Promise<string> {
    await this.sweep()
    const id = randomUUID()
    const text = `INSERT INTO ${this.#schema.tables.mcpOauthFlows}
      (id, owner_id, auth_id, state, verifier, redirect_uri, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, now() + $7::interval)`
    await this.#pool.query(text, [
      id,
      input.ownerId,
      input.authId,
      input.state,
      this.#secrets.seal(input.verifier),
      input.redirectUri,
      `${String(MCP_OAUTH_FLOW_MS)} milliseconds`,
    ])

    return id
  }

  /** One use: the row is deleted as it is read, by id or by the state the authorization server echoed back. */
  async consume(ownerId: string, key: { readonly id?: string | undefined; readonly state?: string | undefined }): Promise<McpOauthFlow> {
    const column = key.id === undefined ? 'state' : 'id'
    const value = key.id ?? key.state
    if (value === undefined) {
      throw new AppError('that sign-in attempt is not one Cake started', {
        statusCode: 400,
        code: 'MCP_OAUTH_FLOW_UNKNOWN',
      })
    }
    const text = `DELETE FROM ${this.#schema.tables.mcpOauthFlows}
      WHERE ${column} = $1 AND owner_id = $2 AND expires_at > now() RETURNING id, auth_id, redirect_uri, verifier`
    const row = (await this.#pool.query<FlowRow>(text, [value, ownerId])).rows[0]
    if (row === undefined) {
      throw new AppError('that sign-in attempt has expired or was already used', {
        statusCode: 400,
        code: 'MCP_OAUTH_FLOW_UNKNOWN',
      })
    }

    return {
      id: row.id,
      authId: row.auth_id,
      redirectUri: row.redirect_uri,
      verifier: this.#secrets.open(row.verifier),
    }
  }

  async sweep(): Promise<void> {
    await this.#pool.query(`DELETE FROM ${this.#schema.tables.mcpOauthFlows} WHERE expires_at <= now()`)
  }
}
