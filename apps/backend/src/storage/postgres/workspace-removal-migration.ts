import type { PostgresSchema } from './schema.js'

/**
 * Workspaces go away (K-design §1.5): a project is top-level, an agent is global or a project's own, and a conversation
 * is filed under a project or under nothing at all.
 *
 * A workspace was the ownership row every other feature had already outgrown: `projects`, `agents`, `skills` and
 * `mcp_servers` each gained a narrower owner (P1, G2, K2), environments became their own places (K1), and what was left
 * in `workspaces` was a name, a list position and a default flag. This migration removes the row and gives its two
 * durable meanings — order and ownership — to `projects`.
 *
 * The conversion is deliberately cheap, because the data is pre-release (K-design §4.1). One project per non-default
 * workspace that has none yet, and threads of the default workspace keep `project_id = NULL`, which is the "No project"
 * group. A workspace's budget is copied to each of its projects; its MCP default auth becomes that project's
 * `project_mcp_auths` row. Provider accounts and `user_credentials` (the GitHub token included) are not touched.
 */
export const workspaceRemovalMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema
  const conversion = 'cake_workspace_projects'
  // A stable uuid per derived project that needs no extension and lets the thread update follow the insert: the
  // workspace's own id, salted so it cannot collide with the environment uuid migration 9 derived from it.
  const derived = `(substr(md5('project:' || w.id::text), 1, 8) || '-' || substr(md5('project:' || w.id::text), 9, 4) ||
    '-' || substr(md5('project:' || w.id::text), 13, 4) || '-' || substr(md5('project:' || w.id::text), 17, 4) ||
    '-' || substr(md5('project:' || w.id::text), 21, 12))::uuid`

  return [
    // --- projects become top-level -------------------------------------------------------------
    `ALTER TABLE ${tables.projects} ADD COLUMN position integer NOT NULL DEFAULT 0`,
    `CREATE INDEX ${indexes.projectsByOwner} ON ${tables.projects} (owner_id, archived_at, name)`,
    // The sidebar's order is the user's arrangement, exactly as the workspace list was.
    `CREATE INDEX ${indexes.projectsByOwnerOrder} ON ${tables.projects} (owner_id, position)`,
    `DROP INDEX ${indexes.projectsBySlug}`,
    // A project names a folder, so its slug is unique among its owner's projects now that there is no workspace to hold
    // two owners' projects apart.
    `CREATE UNIQUE INDEX ${indexes.projectsByOwnerSlug} ON ${tables.projects} (owner_id, slug)`,

    // The conversion below inserts project rows that name no workspace, so the column it reads has to stop demanding
    // one before it runs; the column itself is dropped once nothing reads it any more.
    `ALTER TABLE ${tables.projects} ALTER COLUMN workspace_id DROP NOT NULL`,

    // A workspace carried the approval policy its conversations were gated by, and the project is what is left of that
    // scope: the column moves, and each project inherits the policy of the workspace it was in.
    `ALTER TABLE ${tables.projects} ADD COLUMN approval_policy jsonb NOT NULL DEFAULT '{}'::jsonb`,
    `UPDATE ${tables.projects} p SET approval_policy = w.approval_policy
      FROM ${tables.workspaces} w WHERE w.id = p.workspace_id`,

    // --- one project per non-default workspace that has none yet ---------------------------------
    // A workspace that already has projects keeps them: they are already top-level rows, and inventing a second project
    // for the same container would only add an empty one beside them.
    `CREATE TEMPORARY TABLE ${conversion} AS
      SELECT w.id AS workspace_id, w.owner_id, w.name, w.position, ${derived} AS project_id,
        (SELECT t.environment_id FROM ${tables.chatThreads} t
          WHERE t.workspace_id = w.id AND t.environment_id IS NOT NULL
          ORDER BY t.updated_at DESC LIMIT 1) AS environment_id
      FROM ${tables.workspaces} w
      WHERE NOT w.is_default
        AND NOT EXISTS (SELECT 1 FROM ${tables.projects} p WHERE p.workspace_id = w.id)`,
    // The folder is the environment root (`''`, owner decision): the workspace *was* that root, so a converted project
    // that named a folder would point the conversation's cwd below the repository it already had.
    // The slug is the name's, numbered when the owner already has one: the unique index is what says so.
    // The row keeps its workspace until the column is dropped, so the budget and MCP copies below can follow it.
    `INSERT INTO ${tables.projects} (id, owner_id, workspace_id, name, slug, folder, environment_id, position,
        approval_policy)
      SELECT c.project_id, c.owner_id, c.workspace_id, c.name,
        CASE WHEN c.n = 0 THEN c.base ELSE c.base || '-' || c.n END,
        '', c.environment_id, c.position, w.approval_policy
      FROM (
        SELECT c.*, b.base,
          (SELECT count(*) FROM ${tables.projects} p
            WHERE p.owner_id = c.owner_id AND (p.slug = b.base OR p.slug LIKE b.base || '-%'))
          + row_number() OVER (PARTITION BY c.owner_id, b.base ORDER BY c.position, c.project_id) - 1 AS n
        FROM ${conversion} c
        CROSS JOIN LATERAL (
          SELECT COALESCE(NULLIF(regexp_replace(regexp_replace(lower(c.name), '[^a-z0-9]+', '-', 'g'),
            '(^-+|-+$)', '', 'g'), ''), 'project') AS base
        ) b
      ) c
      JOIN ${tables.workspaces} w ON w.id = c.workspace_id`,
    `UPDATE ${tables.chatThreads} t SET project_id = c.project_id
      FROM ${conversion} c WHERE t.workspace_id = c.workspace_id AND t.project_id IS NULL`,
    // Threads of the default workspace become the "No project" group, which is a group and not a row.
    `UPDATE ${tables.chatThreads} t SET project_id = NULL
      FROM ${tables.workspaces} w WHERE w.id = t.workspace_id AND w.is_default`,
    // A workspace's agents were the agents of its container, so they become its project's agents. An agent of a
    // workspace that kept its own projects has no project to belong to, and one of the default workspace was global
    // already: both are global rows now.
    `UPDATE ${tables.agents} a SET project_id = c.project_id
      FROM ${conversion} c WHERE a.workspace_id = c.workspace_id`,
    // The per-workspace default fell away with the workspace, so at most one global agent may stay the default: a row
    // already named Build wins (that is the global default the seed wrote), otherwise the oldest one. Two defaults in one
    // scope would make "the default agent" answer differently on two reads.
    `UPDATE ${tables.agents} a SET is_default = false
      WHERE a.is_default AND a.project_id IS NULL
        AND a.id <> (SELECT o.id FROM ${tables.agents} o
          WHERE o.owner_id = a.owner_id AND o.is_default AND o.project_id IS NULL
          ORDER BY (o.name = 'Build') DESC, o.created_at, o.id LIMIT 1)`,

    // --- budgets and MCP auth choices move to the project ----------------------------------------
    `CREATE TABLE ${tables.projectBudgets} (
      project_id uuid PRIMARY KEY REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('usd', 'tokens')),
      amount numeric(18, 4) NOT NULL CHECK (amount > 0),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    // A workspace's ceiling becomes the ceiling of each project it held: the cap described a container's spend, and
    // that container is now what its projects share.
    `INSERT INTO ${tables.projectBudgets} (project_id, kind, amount, updated_at)
      SELECT p.id, b.kind, b.amount, b.updated_at
      FROM ${tables.workspaceBudgets} b JOIN ${tables.projects} p ON p.workspace_id = b.workspace_id
      ON CONFLICT (project_id) DO NOTHING`,
    // The one piece of workspace-level MCP state worth keeping: which of a server's auth methods a run defaulted to.
    `INSERT INTO ${tables.projectMcpAuths} (project_id, mcp_server_id, auth_id)
      SELECT p.id, l.mcp_server_id, l.default_auth_id
      FROM ${tables.workspaceMcpServers} l JOIN ${tables.projects} p ON p.workspace_id = l.workspace_id
      WHERE l.default_auth_id IS NOT NULL
      ON CONFLICT DO NOTHING`,

    // --- the workspace-keyed link tables and every workspace column ------------------------------
    `DROP TABLE ${tables.workspaceTools}`,
    `DROP TABLE ${tables.workspaceSkills}`,
    `DROP TABLE ${tables.workspaceMcpServers}`,
    `DROP TABLE ${tables.workspaceBudgets}`,

    `DROP INDEX ${indexes.oneDefaultAgent}`,
    `DROP INDEX ${indexes.agentsByWorkspace}`,
    `DROP INDEX ${indexes.oneGlobalDefaultAgent}`,
    `ALTER TABLE ${tables.agents} DROP COLUMN workspace_id`,
    // A global agent is a row with no project from here on, which is the one predicate `isGlobalAgent` names.
    `CREATE UNIQUE INDEX ${indexes.oneGlobalDefaultAgent} ON ${tables.agents} (owner_id)
      WHERE is_default AND project_id IS NULL`,
    `CREATE INDEX ${indexes.agentsByProject} ON ${tables.agents} (project_id, name)`,

    `DROP INDEX ${indexes.chatThreadsByWorkspace}`,
    `ALTER TABLE ${tables.chatThreads} DROP COLUMN workspace_id`,
    // The sidebar reads one project's conversations; "No project" reads the owner's NULL ones.
    `CREATE INDEX ${indexes.chatThreadsByProject} ON ${tables.chatThreads} (project_id, updated_at DESC)`,

    // The ledger is the month's spend, and a ceiling belongs to a project, so a call is attributed to the project of the
    // conversation that made it. A conversation of the "No project" group is attributed to none, which is not a cap.
    `ALTER TABLE ${tables.usageCalls} ADD COLUMN project_id uuid`,
    `UPDATE ${tables.usageCalls} u SET project_id = t.project_id
      FROM ${tables.chatThreads} t WHERE t.durable_conversation_id = u.conversation_id`,
    `UPDATE ${tables.usageCalls} u SET project_id = t.project_id
      FROM ${tables.delegations} d JOIN ${tables.chatThreads} t ON t.id = d.parent_thread_id
      WHERE d.child_conversation_id = u.conversation_id AND u.project_id IS NULL`,
    `DROP INDEX ${indexes.usageCallsByWorkspace}`,
    `ALTER TABLE ${tables.usageCalls} DROP COLUMN workspace_id`,
    `CREATE INDEX ${indexes.usageCallsByProject} ON ${tables.usageCalls} (project_id, recorded_at)`,
    // An artifact belonged to the workspace its conversation ran in; the project that conversation is filed under is what
    // is left of that, and a conversation of the "No project" group files it under nothing.
    `ALTER TABLE ${tables.artifacts} ADD COLUMN project_id uuid REFERENCES ${tables.projects} (id) ON DELETE CASCADE`,
    `UPDATE ${tables.artifacts} a SET project_id = t.project_id
      FROM ${tables.chatThreads} t WHERE t.durable_conversation_id = a.conversation_id`,
    `ALTER TABLE ${tables.artifacts} DROP COLUMN workspace_id`,

    `DROP INDEX ${indexes.projectsByWorkspace}`,
    `ALTER TABLE ${tables.projects} DROP COLUMN workspace_id`,

    // Last: every foreign key that named it is gone by now.
    `DROP TABLE ${tables.workspaces}`,
    `DROP TABLE ${conversion}`,
  ]
}
