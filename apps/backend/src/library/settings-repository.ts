import { z } from 'zod'

import type { Pool } from 'pg'

import { withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

export const DEFAULT_INDEX_URL = 'https://github.com/Tctcl/cake-pantry/releases/download/index/index.json'

export const DEFAULT_RAW_BASE_URL = 'https://raw.githubusercontent.com/Tctcl/cake-pantry'

/** The pantry repository, for a link to the folder an item came from. Derived from the raw base the same way. */
export const repoUrlOf = (rawBaseUrl: string): string =>
  rawBaseUrl.replace(/^https:\/\/raw\.githubusercontent\.com\//, 'https://github.com/').replace(/\/+$/, '')

/**
 * What one install says about its library. It lives in `app_settings` rather than in the `Settings` record because those
 * two are read by different screens and neither has to know about the other's columns.
 */
export interface LibrarySettings {
  /** The primary index: Cake's own pantry unless the install points somewhere else. */
  readonly indexPath: string
  /** Further indexes, off by default and added by the owner. */
  readonly sources: readonly string[]
  /** Hides community items from the browse list, and refuses installing one. */
  readonly firstPartyOnly: boolean
}

export const defaultLibrarySettings = (indexPath: string = DEFAULT_INDEX_URL): LibrarySettings => ({
  indexPath,
  sources: [],
  firstPartyOnly: false,
})

const KEY = 'library_settings'

const settingsSchema = z
  .object({
    indexPath: z.url(),
    sources: z.array(z.url()).default([]),
    firstPartyOnly: z.boolean().default(false),
  })
  .strict()

/**
 * One row in `app_settings`. A row that is missing or malformed falls back to the defaults, so a hand-edited table cannot
 * stop the library from opening.
 */
export class LibrarySettingsRepository {
  readonly #pool: Pool
  readonly #select: string
  readonly #upsert: string

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#select = `SELECT value FROM ${schema.tables.appSettings} WHERE key = $1`
    this.#upsert = `INSERT INTO ${schema.tables.appSettings} (key, value, updated_at) VALUES ($1, $2::jsonb, now())
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`
  }

  async read(defaultIndex: string = DEFAULT_INDEX_URL): Promise<LibrarySettings> {
    const rows = await withClient(this.#pool, (client) =>
      client.query<{ value: unknown }>(this.#select, [KEY]),
    )
    const parsed = settingsSchema.safeParse(rows.rows[0]?.value)

    return parsed.success ? parsed.data : defaultLibrarySettings(defaultIndex)
  }

  async write(settings: LibrarySettings): Promise<LibrarySettings> {
    const written = {
      indexPath: settings.indexPath,
      sources: [...new Set(settings.sources.filter((source) => source !== settings.indexPath))],
      firstPartyOnly: settings.firstPartyOnly,
    }
    await withClient(this.#pool, (client) => client.query(this.#upsert, [KEY, JSON.stringify(written)]))

    return written
  }
}
