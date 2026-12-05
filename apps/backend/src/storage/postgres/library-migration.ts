import type { PostgresSchema } from './schema.js'

/**
 * The Library (issue #131): a row per item installed from a pantry index.
 *
 * Stored: which Cake object the item became, the source it came from, the version and trust it was installed at, and a
 * snapshot of that version (its manifest and its file hashes). The snapshot is what makes "what changed" answerable
 * without keeping old copies of the item's files: an update diffs it against the new version the index lists. `local_id`
 * carries no foreign key on purpose: it points into four different tables depending on `kind`, and the owning repository
 * already refuses to delete a row something uses.
 */
export const libraryMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.libraryInstalls} (
      id uuid PRIMARY KEY,
      kind text NOT NULL CHECK (kind IN ('agent', 'subagent', 'skill', 'mcp')),
      local_id uuid NOT NULL,
      name text NOT NULL,
      source text NOT NULL,
      source_url text NOT NULL,
      version text NOT NULL,
      commit_sha text NOT NULL,
      trust text NOT NULL CHECK (trust IN ('first-party', 'verified', 'community')),
      snapshot jsonb NOT NULL,
      installed_at timestamptz NOT NULL DEFAULT now()
    )`,
    // One item from one source is installed at most once: installing it again is an update, not a second copy.
    `CREATE UNIQUE INDEX ${indexes.libraryInstallsBySourceName} ON ${tables.libraryInstalls} (kind, source, name)`,
    // The browse and update reads ask "what of this kind is installed" and "what became of this object".
    `CREATE INDEX ${indexes.libraryInstallsByKind} ON ${tables.libraryInstalls} (kind)`,
    `CREATE INDEX ${indexes.libraryInstallsByLocalId} ON ${tables.libraryInstalls} (kind, local_id)`,
  ]
}
