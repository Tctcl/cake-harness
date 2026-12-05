import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import { withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { IndexFile, InstallableKind, LibraryTrust } from './manifest.js'
import type { ItemManifest } from './manifest.js'

/** What an install records about the version it took: enough, with the index, to say what an update would change. */
export interface InstallSnapshot {
  readonly manifest: ItemManifest
  readonly files: readonly IndexFile[]
}

/** One row of `library_installs`: the Cake object an item became, at the version it was installed from. */
export interface LibraryInstall {
  readonly id: string
  readonly kind: InstallableKind
  readonly localId: string
  /** The pantry name, which is also the Cake object's name. */
  readonly name: string
  /** The index URL the item was read from. */
  readonly source: string
  /** The item's folder, for the link the settings page shows. */
  readonly sourceUrl: string
  readonly version: string
  readonly commit: string
  readonly trust: LibraryTrust
  /** The manifest and file hashes the installed version shipped, kept so an update can say what changed. */
  readonly snapshot: InstallSnapshot
  readonly installedAt: string
}

export interface InstallRecord {
  readonly kind: InstallableKind
  readonly localId: string
  readonly name: string
  readonly source: string
  readonly sourceUrl: string
  readonly version: string
  readonly commit: string
  readonly trust: LibraryTrust
  readonly snapshot: InstallSnapshot
}

const COLUMNS = `id, kind, local_id, name, source, source_url, version, commit_sha, trust, snapshot,
  to_char(installed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS installed_at`

interface Row {
  readonly id: string
  readonly kind: InstallableKind
  readonly local_id: string
  readonly name: string
  readonly source: string
  readonly source_url: string
  readonly version: string
  readonly commit_sha: string
  readonly trust: LibraryTrust
  readonly snapshot: InstallSnapshot
  readonly installed_at: string
}

const toInstall = (row: Row): LibraryInstall => ({
  id: row.id,
  kind: row.kind,
  localId: row.local_id,
  name: row.name,
  source: row.source,
  sourceUrl: row.source_url,
  version: row.version,
  commit: row.commit_sha,
  trust: row.trust,
  snapshot: row.snapshot,
  installedAt: row.installed_at,
})

/** Where the library remembers what it installed: the only state an update can be computed from. */
export class LibraryInstallsRepository {
  readonly #pool: Pool
  readonly #table: string

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#table = schema.tables.libraryInstalls
  }

  async list(kind?: InstallableKind): Promise<LibraryInstall[]> {
    const query = kind === undefined
      ? `SELECT ${COLUMNS} FROM ${this.#table} ORDER BY installed_at DESC, name`
      : `SELECT ${COLUMNS} FROM ${this.#table} WHERE kind = $1 ORDER BY installed_at DESC, name`
    const rows = await withClient(this.#pool, (client) => client.query<Row>(query, kind === undefined ? [] : [kind]))

    return rows.rows.map(toInstall)
  }

  async find(kind: InstallableKind, name: string): Promise<LibraryInstall | undefined> {
    const rows = await withClient(this.#pool, (client) =>
      client.query<Row>(`SELECT ${COLUMNS} FROM ${this.#table} WHERE kind = $1 AND name = $2`, [kind, name]),
    )

    return rows.rows[0] === undefined ? undefined : toInstall(rows.rows[0])
  }

  /** The install behind one Cake object, which is how a settings page knows an object is library-owned. */
  async ofLocal(kind: InstallableKind, localId: string): Promise<LibraryInstall | undefined> {
    const rows = await withClient(this.#pool, (client) =>
      client.query<Row>(`SELECT ${COLUMNS} FROM ${this.#table} WHERE kind = $1 AND local_id = $2`, [kind, localId]),
    )

    return rows.rows[0] === undefined ? undefined : toInstall(rows.rows[0])
  }

  async all(): Promise<LibraryInstall[]> {
    return await this.list()
  }

  /** One item from one source is installed once; installing it again is an update, so the row is replaced. */
  async record(input: InstallRecord): Promise<LibraryInstall> {
    const rows = await withClient(this.#pool, (client) =>
      client.query<Row>(
        `INSERT INTO ${this.#table} (id, kind, local_id, name, source, source_url, version, commit_sha, trust, snapshot)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
        ON CONFLICT (kind, source, name) DO UPDATE SET
          local_id = excluded.local_id,
          source_url = excluded.source_url,
          version = excluded.version,
          commit_sha = excluded.commit_sha,
          trust = excluded.trust,
          snapshot = excluded.snapshot,
          installed_at = now()
        RETURNING ${COLUMNS}`,
        [
          randomUUID(),
          input.kind,
          input.localId,
          input.name,
          input.source,
          input.sourceUrl,
          input.version,
          input.commit,
          input.trust,
          JSON.stringify(input.snapshot),
        ],
      ),
    )
    const row = rows.rows[0]
    if (row === undefined) throw new Error('the library install was not recorded')

    return toInstall(row)
  }

  async forget(id: string): Promise<void> {
    await withClient(this.#pool, (client) => client.query(`DELETE FROM ${this.#table} WHERE id = $1`, [id]))
  }
}
