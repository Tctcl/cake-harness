import type { Pool } from 'pg'

import { createPool } from './db.js'
import type { PostgresSchema } from './schema.js'
import { createSchema, migrate } from './schema.js'

/**
 * Cake's own tables: one pool, one schema prefix, migrated. pi-durable's log is *not* here — `chord-postgres` keeps it
 * in a Postgres schema of its own on the same database, so the two are independent and this pool never touches it.
 */
export interface CakeDatabase {
  readonly pool: Pool
  readonly schema: PostgresSchema
  /** Ends the pool. `pg` refuses a second `end`, so the caller closes it once, at shutdown. */
  close(): Promise<void>
}

/** Opens Cake's tables over `connectionString`, applying pending migrations before returning. */
export const openCakeDatabase = async (
  connectionString: string,
  options: {
    readonly prefix?: string
    readonly max?: number
    /**
     * Applies pending migrations before returning. A caller that already knows the schema is current — a test copying
     * a migrated template, for one — passes `false` and skips the replay.
     */
    readonly migrate?: boolean
  } = {},
): Promise<CakeDatabase> => {
  const pool = createPool(connectionString, options.max === undefined ? {} : { max: options.max })
  try {
    const schema = createSchema(options.prefix ?? '')
    if (options.migrate !== false) await migrate(pool, schema)

    return { pool, schema, close: () => pool.end() }
  } catch (error) {
    // A pool left open keeps the process alive, and the caller has nothing to close it with.
    await pool.end().catch(() => undefined)
    throw error
  }
}
