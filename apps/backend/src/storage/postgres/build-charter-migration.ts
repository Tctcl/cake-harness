import { BUILD_AGENT_INSTRUCTIONS, WORKSPACE_AGENT_NAME } from '../../agents/defaults.js'
import type { PostgresSchema } from './schema.js'

/** A migration string is built once and never edits a released version, so the quoting is local to it. */
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`

/**
 * The Builder charter reaches the Build agent an install already has.
 *
 * The seed in `agents/global-defaults.ts` is guarded by `NOT EXISTS` on the profile name, which is what makes it safe to
 * run on every boot and what also means it never revisits a row it wrote once: a Build seeded before the charter existed
 * keeps `instructions = ''` forever. This is the one statement that closes that gap, and it writes only where the column
 * is still empty, so an agent whose instructions were edited — which is the only way that column is worth anything —
 * keeps its own text.
 *
 * Nothing else is converted and nothing here is reversible: before 0.1.0 a schema change is the only upgrade path.
 */
export const buildCharterMigration = (schema: PostgresSchema): readonly string[] => [
  `UPDATE ${schema.tables.agents} SET instructions = ${literal(BUILD_AGENT_INSTRUCTIONS)}
    WHERE kind = 'agent' AND project_id IS NULL AND name = ${literal(WORKSPACE_AGENT_NAME)}
      AND instructions = ''`,
]
