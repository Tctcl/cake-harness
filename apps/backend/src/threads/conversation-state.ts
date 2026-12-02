import type { Pool } from 'pg'

import type { PostgresSchema } from '../storage/postgres/schema.js'

/** How much a conversation may pin. A few hundred tokens is a memory aid, not a document store. */
export const STATE_LIMIT = 4_000

/**
 * The block a conversation keeps for itself: decisions already made, questions still open, and dead ends worth not
 * re-entering. A long session loses its middle to compaction — including the negative knowledge, which is the expensive
 * part — so this is re-stated in every reminder rather than left to whatever the summary kept.
 *
 * It belongs to the conversation, not to an agent or a workspace: a sub agent's conversation has its own, and switching
 * agents keeps the same memory, because it is the conversation that is being carried on.
 */
export interface ConversationStateRepository {
  /** The block as it stands, or undefined when the conversation has pinned nothing. */
  read(conversationId: number): Promise<string | undefined>
  /** Replace the block; an empty text forgets it. */
  write(conversationId: number, state: string): Promise<void>
}

interface StateRow {
  readonly state: string
}

export class PostgresConversationState implements ConversationStateRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  async read(conversationId: number): Promise<string | undefined> {
    const result = await this.#pool.query<StateRow>(
      `SELECT state FROM ${this.#schema.tables.conversationState} WHERE conversation_id = $1`,
      [conversationId],
    )

    return result.rows[0]?.state
  }

  async write(conversationId: number, state: string): Promise<void> {
    // An empty block is forgetting it, and a row cannot say that: no row means the conversation pinned nothing, which is
    // also what `read` answers, so the tombstone would be a third state nothing distinguishes.
    if (state === '') {
      await this.#pool.query(
        `DELETE FROM ${this.#schema.tables.conversationState} WHERE conversation_id = $1`,
        [conversationId],
      )

      return
    }

    await this.#pool.query(
      `INSERT INTO ${this.#schema.tables.conversationState} (conversation_id, state)
        VALUES ($1, $2)
        ON CONFLICT (conversation_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [conversationId, state.slice(0, STATE_LIMIT)],
    )
  }
}
