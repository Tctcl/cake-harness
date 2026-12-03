import { randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { mintShareToken } from './share-token.js'

/** What a token opens: one artifact, or one conversation. */
export type ShareKind = 'artifact' | 'conversation'

/** A stored link. The token is the secret; the rest is what the Settings list and the resolver read. */
export interface ShareLink {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly targetId: string
  /** `null` shares the whole conversation; an array shares exactly those durable entry ids. */
  readonly entryIds: readonly number[] | null
  readonly createdBy: string
  readonly createdAt: Date
  readonly expiresAt: Date | null
  readonly revokedAt: Date | null
}

/** A link as the Settings list shows it: what it opens, by name. */
export interface ShareLinkView extends ShareLink {
  /** The artifact's name or the conversation's title; `null` when the target was deleted. */
  readonly targetName: string | null
}

export interface ShareLinkInput {
  readonly kind: ShareKind
  readonly targetId: string
  readonly entryIds?: readonly number[] | null
  readonly expiresAt: Date | null
}

interface ShareLinkRow {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly target_id: string
  readonly entry_ids: readonly string[] | null
  readonly created_by: string
  readonly created_at: Date
  readonly expires_at: Date | null
  readonly revoked_at: Date | null
}

interface ShareLinkViewRow extends ShareLinkRow {
  readonly target_name: string | null
}

/** `bigint[]` arrives as an array of strings, because a bigint may not survive a `number`. */
const entryIdsOf = (column: readonly string[] | null): readonly number[] | null =>
  column === null ? null : column.map(Number)

const COLUMNS = 'id, token, kind, target_id, entry_ids, created_by, created_at, expires_at, revoked_at'

const toLink = (row: ShareLinkRow): ShareLink => ({
  id: row.id,
  token: row.token,
  kind: row.kind,
  targetId: row.target_id,
  entryIds: entryIdsOf(row.entry_ids),
  createdBy: row.created_by,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
})

/**
 * `share_links` over the pool Cake's tables share. A token is looked up without an owner — that is what makes it a link —
 * and every other read is scoped to the person who created it.
 */
export class ShareLinkRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  async create(createdBy: string, input: ShareLinkInput): Promise<ShareLink> {
    const rows = await this.#select<ShareLinkRow>(
      `INSERT INTO ${this.#schema.tables.shareLinks}
        (id, token, kind, target_id, entry_ids, created_by, expires_at)
        VALUES ($1, $2, $3, $4, $5::bigint[], $6, $7::timestamptz)
        RETURNING ${COLUMNS}`,
      [
        randomUUID(),
        mintShareToken(),
        input.kind,
        input.targetId,
        // Bound as text and cast by the column's own type: an empty selection never reaches here, the api refuses it.
        input.entryIds === undefined || input.entryIds === null ? null : input.entryIds.map(String),
        createdBy,
        input.expiresAt === null ? null : input.expiresAt.toISOString(),
      ],
    )
    const row = rows[0]
    if (row === undefined) throw new Error('the share link was not stored')

    return toLink(row)
  }

  /** The links this person created, newest first, with the name of whatever each one opens. */
  async list(createdBy: string): Promise<ShareLinkView[]> {
    const values: Value[] = [createdBy]
    const rows = await this.#select<ShareLinkViewRow>(
      `SELECT ${COLUMNS.split(', ').map((column) => `s.${column}`).join(', ')},
          CASE WHEN s.kind = 'artifact' THEN a.name ELSE t.title END AS target_name
        FROM ${this.#schema.tables.shareLinks} s
        LEFT JOIN ${this.#schema.tables.artifacts} a ON s.kind = 'artifact' AND a.id = s.target_id
        LEFT JOIN ${this.#schema.tables.chatThreads} t ON s.kind = 'conversation' AND t.id = s.target_id
        WHERE s.created_by = $1
        ORDER BY s.created_at DESC`,
      values,
    )

    return rows.map((row) => ({ ...toLink(row), targetName: row.target_name }))
  }

  /** Revokes one of this person's live links; answers whether there was one to revoke. */
  async revoke(createdBy: string, id: string): Promise<boolean> {
    const rows = await this.#select<{ id: string }>(
      `UPDATE ${this.#schema.tables.shareLinks} SET revoked_at = now()
        WHERE id = $1 AND created_by = $2 AND revoked_at IS NULL
        RETURNING id`,
      [id, createdBy],
    )

    return rows.length > 0
  }

  /**
   * One link by its token, revoked or not: the caller decides what a dead link means, and a revoked one has to be told
   * apart from a token that never existed only if the product ever wants to say so.
   */
  async findByToken(token: string): Promise<ShareLink | undefined> {
    const rows = await this.#select<ShareLinkRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.shareLinks} WHERE token = $1`,
      [token],
    )
    const row = rows[0]

    return row === undefined ? undefined : toLink(row)
  }

  /** Runs one statement on a checked-out client, which is what `rowsOf` needs; the pool hands it out per call. */
  async #select<R extends QueryResultRow>(text: string, values: readonly Value[] = []): Promise<R[]> {
    return await withClient(this.#pool, (client) => rowsOf<R>(client, text, values))
  }
}
