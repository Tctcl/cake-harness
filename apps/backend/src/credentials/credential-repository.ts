import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import type { SecretBox } from '../auth/secret-box.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/**
 * What a credential is for. An `mcp` key authenticates one MCP server, which is what `mcpId` says; a `github-token` is
 * delivered to workspace containers; a `brave-search` key is what `web_search` spends. A provider account is not here: it
 * is a model provider's sign-in with its own table (`provider_accounts`), because it carries far more than a secret.
 */
export type CredentialKind = 'mcp' | 'github-token' | 'brave-search'

/** A credential as the API serves it: the secret is written, never read back. */
export interface Credential {
  readonly id: string
  readonly kind: CredentialKind
  readonly name: string
  /** ISO 8601, or `null` for a key that does not expire. */
  readonly expiresAt: string | null
  readonly note: string | null
  /** The MCP server this key answers for, for `kind: 'mcp'`. Free text: a key may be created before its server. */
  readonly mcpId: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface CredentialInput {
  readonly kind: CredentialKind
  readonly name: string
  readonly value: string
  readonly expiresAt?: string | null
  readonly note?: string | null
  readonly mcpId?: string | null
}

interface CredentialRow {
  readonly id: string
  readonly kind: CredentialKind
  readonly name: string
  readonly expires_at: Date | null
  readonly note: string | null
  readonly mcp_id: string | null
  readonly created_at: Date
  readonly updated_at: Date
}

const COLUMNS = 'id, kind, name, expires_at, note, mcp_id, created_at, updated_at'

const toCredential = (row: CredentialRow): Credential => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  expiresAt: row.expires_at?.toISOString() ?? null,
  note: row.note,
  mcpId: row.mcp_id,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
})

/** A date the client sent as an ISO string, stored as a timestamp; `null` stays `null`, which means "never". */
const toDate = (value: string | null): Date | null => (value === null ? null : new Date(value))

/**
 * The secrets a user owns, one row per key. Kept out of the capability tables on purpose: a key outlives the server it
 * authenticates, so deleting an MCP server must not delete the key someone pasted into this page.
 *
 * Values are sealed with the install's `SECRET_KEY` before they are written, the same way `AccountRepository` seals a
 * provider account's secret.
 */
export class CredentialRepository {
  constructor(
    private readonly pool: Pool,
    private readonly schema: PostgresSchema,
    private readonly secrets: SecretBox,
  ) {}

  /** Newest first, which is the order the page shows and the order of "what did I just add". */
  async list(ownerId: string): Promise<Credential[]> {
    const { rows } = await this.pool.query<CredentialRow>(
      `SELECT ${COLUMNS} FROM ${this.schema.tables.userCredentials}
        WHERE owner_id = $1
        ORDER BY created_at DESC`,
      [ownerId],
    )

    return rows.map(toCredential)
  }

  async find(ownerId: string, id: string): Promise<Credential | undefined> {
    const { rows } = await this.pool.query<CredentialRow>(
      `SELECT ${COLUMNS} FROM ${this.schema.tables.userCredentials} WHERE owner_id = $1 AND id = $2`,
      [ownerId, id],
    )

    const [row] = rows

    return row === undefined ? undefined : toCredential(row)
  }

  async create(ownerId: string, input: CredentialInput): Promise<Credential> {
    const text = `INSERT INTO ${this.schema.tables.userCredentials}
        (id, owner_id, kind, name, value, expires_at, note, mcp_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING ${COLUMNS}`
    const { rows } = await this.pool.query<CredentialRow>(text, [
      randomUUID(),
      ownerId,
      input.kind,
      input.name,
      this.secrets.seal(input.value),
      toDate(input.expiresAt ?? null),
      input.kind === 'mcp' ? (input.note ?? null) : null,
      input.kind === 'mcp' ? (input.mcpId ?? null) : null,
    ])

    const [row] = rows
    if (row === undefined) throw new Error('the credential was not written')

    return toCredential(row)
  }

  /** The newest GitHub token is the one delivered to newly started workspace containers. */
  async readGithubToken(ownerId: string): Promise<string | undefined> {
    return await this.#latest(ownerId, 'github-token')
  }

  /** The newest Brave Search key is the one `web_search` spends; `undefined` until one is added. */
  async readBraveSearchKey(ownerId: string): Promise<string | undefined> {
    return await this.#latest(ownerId, 'brave-search')
  }

  async #latest(ownerId: string, kind: CredentialKind): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ readonly value: string }>(
      `SELECT value FROM ${this.schema.tables.userCredentials}
        WHERE owner_id = $1 AND kind = $2 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [ownerId, kind],
    )
    const row = rows[0]

    return row === undefined ? undefined : this.secrets.open(row.value)
  }

  /**
   * The secret behind one credential, for the caller that is about to hand it to what it authenticates — currently an MCP
   * server launched for a run. `undefined` for an id that is unknown or somebody else's, which are the same answer here.
   */
  async readValue(ownerId: string, id: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ readonly value: string }>(
      `SELECT value FROM ${this.schema.tables.userCredentials} WHERE owner_id = $1 AND id = $2`,
      [ownerId, id],
    )
    const row = rows[0]

    return row === undefined ? undefined : this.secrets.open(row.value)
  }

  /** `false` when the id is unknown or belongs to somebody else, which are the same answer at this layer. */
  async remove(ownerId: string, id: string): Promise<boolean> {
    const text = `DELETE FROM ${this.schema.tables.userCredentials} WHERE owner_id = $1 AND id = $2`
    const { rowCount } = await this.pool.query(text, [ownerId, id])

    return rowCount === 1
  }
}
