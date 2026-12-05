import { createHash, randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient, withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { ArtifactKind } from './artifact-kind.js'
import { artifactKind } from './artifact-kind.js'

/** One file an agent sent to a conversation, as a card and a download read it. It carries no bytes. */
export interface Artifact {
  readonly id: string
  readonly ownerId: string
  readonly projectId: string | null
  readonly conversationId: number
  /** The tool call that sent it, when an agent did; a person's own artifact has none. */
  readonly callId: string | null
  readonly createdBy: 'agent' | 'user'
  readonly name: string
  readonly mimeType: string
  readonly kind: ArtifactKind
  readonly size: number
  readonly sha256: string
  readonly createdAt: Date
}

export interface ArtifactInput {
  readonly projectId: string | null
  readonly conversationId: number
  readonly callId?: string | undefined
  readonly createdBy: 'agent' | 'user'
  readonly name: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

interface ArtifactRow {
  readonly id: string
  readonly owner_id: string
  readonly project_id: string | null
  readonly conversation_id: string
  readonly call_id: string | null
  readonly created_by: 'agent' | 'user'
  readonly name: string
  readonly mime_type: string
  readonly size: string
  readonly sha256: string
  readonly created_at: Date
}

/** Metadata only: the bytes are a second table, so no listing ever carries them. */
const COLUMNS = `id, owner_id, project_id, conversation_id, call_id, created_by, name, mime_type, size, sha256,
  created_at`

const toArtifact = (row: ArtifactRow): Artifact => ({
  id: row.id,
  ownerId: row.owner_id,
  projectId: row.project_id,
  conversationId: Number(row.conversation_id),
  callId: row.call_id,
  createdBy: row.created_by,
  name: row.name,
  mimeType: row.mime_type,
  kind: artifactKind(row.mime_type, row.name),
  // `bigint` arrives as a string, and a size beyond 2^53 bytes is not a file any browser downloads.
  size: Number(row.size),
  sha256: row.sha256,
  createdAt: row.created_at,
})

/**
 * `artifacts` and `artifact_contents` over the pool Cake's tables share.
 *
 * Every read is scoped by owner in the query rather than checked afterwards: another owner's artifact is then simply not
 * found, so no handler can forget the check and no response confirms that the id exists.
 */
export class ArtifactRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  /** Stores the metadata and the bytes together: an artifact without content, or content without a row, is not a state. */
  async create(ownerId: string, input: ArtifactInput): Promise<Artifact> {
    const id = randomUUID()
    const sha256 = createHash('sha256').update(input.bytes).digest('hex')
    const { tables } = this.#schema

    return await withTransaction(this.#pool, async (client) => {
      const inserted = await rowsOf<ArtifactRow>(
        client,
        `INSERT INTO ${tables.artifacts}
          (id, owner_id, project_id, conversation_id, call_id, created_by, name, mime_type, size, sha256)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING ${COLUMNS}`,
        [
          id,
          ownerId,
          input.projectId,
          input.conversationId,
          input.callId ?? null,
          input.createdBy,
          input.name,
          input.mimeType,
          input.bytes.byteLength,
          sha256,
        ],
      )
      await client.query(
        `INSERT INTO ${tables.artifactContents} (artifact_id, content) VALUES ($1, $2)`,
        [id, Buffer.from(input.bytes)],
      )

      const row = inserted[0]
      if (row === undefined) throw new Error('the artifact was not stored')

      return toArtifact(row)
    })
  }

  /** One artifact of this owner, or `undefined` — including when the id belongs to somebody else. */
  async find(ownerId: string, id: string): Promise<Artifact | undefined> {
    const values: Value[] = [id, ownerId]
    const rows = await this.#select<ArtifactRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.artifacts} WHERE id = $1 AND owner_id = $2`,
      values,
    )
    const row = rows[0]

    return row === undefined ? undefined : toArtifact(row)
  }

  /** The bytes of one artifact of this owner, or `undefined`. */
  async content(ownerId: string, id: string): Promise<Uint8Array | undefined> {
    const rows = await this.#select<{ content: Buffer }>(
      `SELECT c.content FROM ${this.#schema.tables.artifactContents} c
        JOIN ${this.#schema.tables.artifacts} a ON a.id = c.artifact_id
        WHERE a.id = $1 AND a.owner_id = $2`,
      [id, ownerId],
    )

    return rows[0]?.content
  }

  /** Everything one conversation's agent sent, oldest first: the order the transcript asked for it. */
  async listForConversation(ownerId: string, conversationId: number): Promise<Artifact[]> {
    const rows = await this.#select<ArtifactRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.artifacts}
        WHERE owner_id = $1 AND conversation_id = $2 ORDER BY created_at ASC`,
      [ownerId, conversationId],
    )

    return rows.map(toArtifact)
  }

  /** Runs one statement on a checked-out client, which is what `rowsOf` needs; the pool hands it out per call. */
  async #select<R extends QueryResultRow>(text: string, values: readonly Value[] = []): Promise<R[]> {
    return await withClient(this.#pool, (client) => rowsOf<R>(client, text, values))
  }
}
