import type { Pool } from 'pg'

import type { Queryable } from '../storage/postgres/db.js'
import { withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { DEFAULT_MODEL_KEY } from './run-settings.js'
import {
  BUILD_AGENT_INSTRUCTIONS,
  GLOBAL_BUILD_DESCRIPTION,
  PLAN_AGENT_DESCRIPTION,
  PLAN_AGENT_INSTRUCTIONS,
  PLAN_AGENT_NAME,
  WORKSPACE_AGENT_NAME,
} from '../agents/defaults.js'

/** The local literal helper: a migration string is built once and never edits a released version. */
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`

/** The tools Plan may use, today's workspace Plan seed. `todo_complete` is absent: checks need a container. */
export const GLOBAL_PLAN_TOOL_NAMES = [
  'read',
  'grep',
  'find',
  'ls',
  'git',
  'web_fetch',
  'ask_user',
  'todo_update',
  // It plans against a project, so it reads one and writes the items its plan becomes; `project_item_update` would let
  // it close work it never did.
  'project_read',
  'project_item_add',
  'project_link',
] as const

/** The read-only tools Explore gets, so a delegation can never write what the parent asked it to look at. */
export const GLOBAL_EXPLORE_TOOL_NAMES = [
  'read',
  'grep',
  'find',
  'ls',
  'git',
  'web_fetch',
  'project_read',
] as const

export const GLOBAL_EXPLORE_NAME = 'Explore'
export const GLOBAL_EXPLORE_DESCRIPTION =
  'Reads and reports: explores a codebase and answers, never edits or runs a change.'
export const GLOBAL_EXPLORE_INSTRUCTIONS = `You explore and report. Read files, search the tree, inspect git history and fetch anything public you need; never write, edit or run a command that changes something. Answer with what you found, naming the files and lines that support it, and state plainly what you could not determine.`

const names = (tools: readonly string[]): string => tools.map((name) => literal(name)).join(', ')

/**
 * One owner's global profiles, seeded once. They are statements rather than an ORM path because a migration and a boot
 * need exactly the same rows: Build (default, allow-all), Plan (read-only) and the Explore sub agent
 * (`callable_by_all`, so `delegate` exists in every project without anyone creating a sub agent first).
 *
 * Every statement is keyed on the name and guarded by `NOT EXISTS`, so running the list twice creates nothing and never
 * overwrites an edit. A grant is written only for a seeded profile that still carries no grant at all: removing one tool
 * from Plan survives a restart, while a profile that was seeded before the catalog existed still gets its grants at boot.
 */
export const globalAgentSeedStatements = (
  schema: PostgresSchema,
  /**
   * Which column says "global". Boot runs after migration 47, when that is `project_id`; migration 44 itself runs before
   * the column exists and still means `workspace_id IS NULL`. Both calls must write the same three profiles, so the
   * statements are shared and only the name of the column differs.
   */
  globalColumn: 'workspace_id' | 'project_id' = 'project_id',
): readonly string[] => {
  const { tables } = schema
  const globalBuild = `a.owner_id = u.id AND a.${globalColumn} IS NULL AND a.kind = 'agent'
    AND a.name = ${literal(WORKSPACE_AGENT_NAME)}`
  const globalPlan = `a.owner_id = u.id AND a.${globalColumn} IS NULL AND a.kind = 'agent'
    AND a.name = ${literal(PLAN_AGENT_NAME)}`
  const globalExplore = `a.owner_id = u.id AND a.${globalColumn} IS NULL AND a.kind = 'subagent'
    AND a.name = ${literal(GLOBAL_EXPLORE_NAME)}`

  // Grants are written for a seeded profile that carries none yet, not for the row this run inserted: the boot seed
  // runs after the registry sync and the migration may run before it, and both must leave the same three profiles.
  const noGrantsYet = `NOT EXISTS (SELECT 1 FROM ${tables.agentTools} x WHERE x.agent_id = a.id)`
  const grant = (name: string, kind: 'agent' | 'subagent', tools: readonly string[]): string =>
    `INSERT INTO ${tables.agentTools} (agent_id, tool_id)
      SELECT a.id, t.id FROM ${tables.agents} a
      JOIN ${tables.tools} t ON t.owner_id = a.owner_id AND t.name = ANY(ARRAY[${names(tools)}])
      WHERE a.${globalColumn} IS NULL AND a.kind = '${kind}'
        AND a.name = ${literal(name)} AND ${noGrantsYet}
      ON CONFLICT DO NOTHING`

  return [
    `INSERT INTO ${tables.agents}
      (id, owner_id, ${globalColumn}, kind, name, description, is_default, allow_all, instructions)
      SELECT gen_random_uuid(), u.id, NULL, 'agent', ${literal(WORKSPACE_AGENT_NAME)},
        ${literal(GLOBAL_BUILD_DESCRIPTION)}, true, true, ${literal(BUILD_AGENT_INSTRUCTIONS)}
      FROM ${tables.users} u
      WHERE NOT EXISTS (SELECT 1 FROM ${tables.agents} a WHERE ${globalBuild})`,
    `INSERT INTO ${tables.agents}
      (id, owner_id, ${globalColumn}, kind, name, description, is_default, allow_all, instructions)
      SELECT gen_random_uuid(), u.id, NULL, 'agent', ${literal(PLAN_AGENT_NAME)},
        ${literal(PLAN_AGENT_DESCRIPTION)}, false, false, ${literal(PLAN_AGENT_INSTRUCTIONS)}
      FROM ${tables.users} u
      WHERE NOT EXISTS (SELECT 1 FROM ${tables.agents} a WHERE ${globalPlan})`,
    grant(PLAN_AGENT_NAME, 'agent', GLOBAL_PLAN_TOOL_NAMES),
    `INSERT INTO ${tables.agents}
      (id, owner_id, ${globalColumn}, kind, name, description, allow_all, callable_by_all, model_id,
       allowed_models, instructions)
      SELECT gen_random_uuid(), u.id, NULL, 'subagent', ${literal(GLOBAL_EXPLORE_NAME)},
        ${literal(GLOBAL_EXPLORE_DESCRIPTION)}, false, true, ${literal(DEFAULT_MODEL_KEY)},
        ARRAY[${literal(DEFAULT_MODEL_KEY)}], ${literal(GLOBAL_EXPLORE_INSTRUCTIONS)}
      FROM ${tables.users} u
      WHERE NOT EXISTS (SELECT 1 FROM ${tables.agents} a WHERE ${globalExplore})`,
    grant(GLOBAL_EXPLORE_NAME, 'subagent', GLOBAL_EXPLORE_TOOL_NAMES),
  ]
}

/** Runs the seed list through one client; safe on every boot because every statement is guarded by `NOT EXISTS`. */
export const seedGlobalAgents = async (pool: Pool, schema: PostgresSchema): Promise<void> => {
  await withClient(pool, async (client) => {
    for (const statement of globalAgentSeedStatements(schema)) await client.query(statement)
  })
}

/** The seed as one call a caller can observe, for tests and for a bootstrap that wants to log what it wrote. */
export const seedGlobalAgentsOn = async (client: Queryable, schema: PostgresSchema): Promise<void> => {
  for (const statement of globalAgentSeedStatements(schema)) await client.query(statement)
}
