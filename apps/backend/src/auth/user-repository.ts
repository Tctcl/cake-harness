import type { Pool } from 'pg'

import { withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/**
 * The one person who signs in: a name, a password hash and an optional second factor. An install has exactly this row,
 * so there is no list to read and no role to join.
 */
export interface UserRecord {
  readonly id: string
  readonly username: string | null
  readonly displayName: string
  readonly gitName: string | null
  readonly gitEmail: string | null
  readonly passwordHash: string | null
  /** Sealed with the key from `.env`; `null` when this person has not enrolled a second factor. */
  readonly totpSecret: string | null
  readonly totpConfirmedAt: Date | null
  readonly createdAt: Date
}

interface UserRow {
  readonly id: string
  readonly username: string | null
  readonly display_name: string
  readonly git_name: string | null
  readonly git_email: string | null
  readonly password_hash: string | null
  readonly totp_secret: string | null
  readonly totp_confirmed_at: Date | null
  readonly created_at: Date
}

const toUser = (row: UserRow): UserRecord => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  gitName: row.git_name,
  gitEmail: row.git_email,
  passwordHash: row.password_hash,
  totpSecret: row.totp_secret,
  totpConfirmedAt: row.totp_confirmed_at,
  createdAt: row.created_at,
})

/** Usernames are stored lowercased, so `Admin` and `admin` are one account rather than two that look alike. */
export const normaliseUsername = (username: string): string => username.trim().toLowerCase()

export class UserRepository {
  readonly #pool: Pool
  /** Fixed statements live beside the columns they name, so a call site binds only values. */
  readonly #select: string
  readonly #setPassword: string
  readonly #clearTotp: string
  readonly #confirmTotp: string
  readonly #rename: string
  readonly #setGitIdentity: string

  constructor(pool: Pool, schema: PostgresSchema) {
    const { users } = schema.tables
    this.#pool = pool
    this.#select = `SELECT id, username, display_name, git_name, git_email, password_hash, totp_secret, totp_confirmed_at,
        created_at
      FROM ${users}`
    this.#setPassword = `UPDATE ${users} SET password_hash = $2 WHERE id = $1`
    this.#clearTotp = `UPDATE ${users} SET totp_secret = $2, totp_confirmed_at = NULL WHERE id = $1`
    this.#confirmTotp = `UPDATE ${users} SET totp_confirmed_at = now() WHERE id = $1`
    this.#rename = `UPDATE ${users} SET username = $2, display_name = $3 WHERE id = $1`
    this.#setGitIdentity = `UPDATE ${users} SET git_name = $2, git_email = $3 WHERE id = $1`
  }

  async findById(id: string): Promise<UserRecord | undefined> {
    const text = `${this.#select} WHERE id = $1`
    const rows = await withClient(this.#pool, (client) => client.query<UserRow>(text, [id]))
    const row = rows.rows[0]

    return row === undefined ? undefined : toUser(row)
  }

  /** Case-insensitive on purpose: a sign-in that fails because of a capital letter is a support ticket, not security. */
  async findByUsername(username: string): Promise<UserRecord | undefined> {
    const text = `${this.#select} WHERE lower(username) = $1`
    const rows = await withClient(this.#pool, (client) => client.query<UserRow>(text, [normaliseUsername(username)]))
    const row = rows.rows[0]

    return row === undefined ? undefined : toUser(row)
  }

  async setPassword(id: string, passwordHash: string): Promise<void> {
    await withClient(this.#pool, (client) => client.query(this.#setPassword, [id, passwordHash]))
  }

  /** A new secret starts unconfirmed: the row only counts once a code generated from it came back. */
  async setTotpSecret(id: string, sealed: string | null): Promise<void> {
    await withClient(this.#pool, (client) => client.query(this.#clearTotp, [id, sealed]))
  }

  async confirmTotp(id: string): Promise<void> {
    await withClient(this.#pool, (client) => client.query(this.#confirmTotp, [id]))
  }

  async rename(id: string, username: string, displayName: string): Promise<void> {
    await withClient(this.#pool, (client) =>
      client.query(this.#rename, [id, normaliseUsername(username), displayName]),
    )
  }

  async setGitIdentity(id: string, name: string, email: string): Promise<UserRecord | undefined> {
    await withClient(this.#pool, (client) => client.query(this.#setGitIdentity, [id, name, email]))

    return this.findById(id)
  }
}
