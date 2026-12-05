import { randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { ShareScope } from './scope.js'
import { DEFAULT_SHARE_SCOPE, scopeDocument, scopeOf } from './scope.js'
import { mintShareToken } from './share-token.js'

/** What a token opens: one artifact, or one conversation. */
export type ShareKind = 'artifact' | 'conversation'

/** A stored link. The token is the secret; the rest is what the Settings list and the resolver read. */
export interface ShareLink {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly targetId: string
  /** What the link may show besides the words. An artifact link has no use for it and keeps the default. */
  readonly scope: ShareScope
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
  readonly scope?: ShareScope | undefined
  readonly expiresAt: Date | null
}

/** A changed link: whatever is absent stays as it was. */
export interface ShareLinkPatch {
  readonly scope?: ShareScope | undefined
  readonly expiresAt?: Date | null | undefined
}

interface ShareLinkRow {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly target_id: string
  readonly scope: unknown
  readonly created_by: string
  readonly created_at: Date
  readonly expires_at: Date | null
  readonly revoked_at: Date | null
}

interface ShareLinkViewRow extends ShareLinkRow {
  readonly target_name: string | null
}

const COLUMNS = 'id, token, kind, target_id, scope, created_by, created_at, expires_at, revoked_at'

const toLink = (row: ShareLinkRow): ShareLink => ({
  id: row.id,
  token: row.token,
  kind: row.kind,
  targetId: row.target_id,
  scope: scopeOf(row.scope),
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
        (id, token, kind, target_id, scope, created_by, expires_at)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::timestamptz)
        RETURNING ${COLUMNS}`,
      [
        randomUUID(),
        mintShareToken(),
        input.kind,
        input.targetId,
        JSON.stringify(scopeDocument(input.scope ?? DEFAULT_SHARE_SCOPE)),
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

  /**
   * Changes what a live link shows and when it dies; answers the row, or `undefined` when the link is unknown, another
   * owner's or already revoked. A revoked link is not editable, because it is not readable either.
   */
  async update(createdBy: string, id: string, patch: ShareLinkPatch): Promise<ShareLink | undefined> {
    const assignments: string[] = []
    const values: Value[] = [id, createdBy]
    if (patch.scope !== undefined) {
      values.push(JSON.stringify(scopeDocument(patch.scope)))
      assignments.push(`scope = $${String(values.length)}::jsonb`)
    }
    if (patch.expiresAt !== undefined) {
      values.push(patch.expiresAt === null ? null : patch.expiresAt.toISOString())
      assignments.push(`expires_at = $${String(values.length)}::timestamptz`)
    }
    if (assignments.length === 0) {
      const rows = await this.#select<ShareLinkRow>(
        `SELECT ${COLUMNS} FROM ${this.#schema.tables.shareLinks}
          WHERE id = $1 AND created_by = $2 AND revoked_at IS NULL`,
        [id, createdBy],
      )
      const row = rows[0]

      return row === undefined ? undefined : toLink(row)
    }
    const rows = await this.#select<ShareLinkRow>(
      `UPDATE ${this.#schema.tables.shareLinks} SET ${assignments.join(', ')}
        WHERE id = $1 AND created_by = $2 AND revoked_at IS NULL
        RETURNING ${COLUMNS}`,
      values,
    )
    const row = rows[0]

    return row === undefined ? undefined : toLink(row)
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
