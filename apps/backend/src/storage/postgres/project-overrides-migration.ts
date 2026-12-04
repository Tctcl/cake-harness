import type { PostgresSchema } from './schema.js'

/**
 * Projects choose from the owner's shared catalog instead of copying it (K-design §1.3).
 *
 * A global row is a row with no `project_id`: the owner's agents, skills and MCP servers are global, and a row a project
 * owns names it. Projects only ever take things away from that shared set, so the three exclusion tables are the whole
 * of "this project does not use that": there is no adoption table, and a global item nobody excluded is available.
 *
 * `project_mcp_auths` is the one thing a project chooses rather than refuses: which of a global server's auth methods
 * its runs use. An agent's own grant still wins for that agent, which is why this is a default and not a ceiling.
 */
export const projectOverridesMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema

  return [
    `ALTER TABLE ${tables.agents} ADD COLUMN project_id uuid REFERENCES ${tables.projects} (id) ON DELETE CASCADE`,
    `ALTER TABLE ${tables.skills} ADD COLUMN project_id uuid REFERENCES ${tables.projects} (id) ON DELETE CASCADE`,
    `ALTER TABLE ${tables.mcpServers} ADD COLUMN project_id uuid REFERENCES ${tables.projects} (id) ON DELETE CASCADE`,

    // A project's own default for one global server. `id` is the pair, so a server can only be pointed at one auth.
    `CREATE TABLE ${tables.projectMcpAuths} (
      project_id uuid NOT NULL REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      auth_id uuid NOT NULL,
      PRIMARY KEY (project_id, mcp_server_id),
      FOREIGN KEY (auth_id, mcp_server_id) REFERENCES ${tables.mcpServerAuths} (id, mcp_server_id) ON DELETE CASCADE
    )`,

    `CREATE TABLE ${tables.projectAgentExclusions} (
      project_id uuid NOT NULL REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      PRIMARY KEY (project_id, agent_id)
    )`,
    `CREATE TABLE ${tables.projectSkillExclusions} (
      project_id uuid NOT NULL REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      skill_id uuid NOT NULL REFERENCES ${tables.skills} (id) ON DELETE CASCADE,
      PRIMARY KEY (project_id, skill_id)
    )`,
    `CREATE TABLE ${tables.projectMcpExclusions} (
      project_id uuid NOT NULL REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      PRIMARY KEY (project_id, mcp_server_id)
    )`,
  ]
}
