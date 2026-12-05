/**
 * The agent every user starts with, and the ids the pre-47 seed used for it and for the default group that migration 47
 * converts into a project. Fixed ids rather than random ones, for the same reason as `LOCAL_USER_ID`: a restart must
 * find the rows the schema seeded, not add another. Both are immutable, so nothing rewrites them later.
 */
export const DEFAULT_WORKSPACE_ID = '00000000-0000-4000-8000-000000000002'
export const DEFAULT_AGENT_ID = '00000000-0000-4000-8000-000000000003'

/**
 * A capability list holding `'*'` grants everything, including tools that do not exist yet. The default workspace and
 * its agent carry it so a new capability needs no migration to reach them.
 */
export const ALL_CAPABILITIES = '*'

export const DEFAULT_WORKSPACE_NAME = 'General'
export const DEFAULT_AGENT_NAME = 'General'

/** What migration 4 seeded before General gained a container; migration 22 rewrites only this exact copy. */
export const LEGACY_DEFAULT_WORKSPACE_DESCRIPTION =
  'Every tool, MCP server and skill. Sessions here run on this host, not in an environment.'

export const DEFAULT_WORKSPACE_DESCRIPTION =
  'Every tool, MCP server and skill. Sessions have no shell or file tools; the container only runs skills and MCP servers.'

/** What migration 4 seeded; kept verbatim because a released migration is never edited. */
export const DEFAULT_AGENT_DESCRIPTION = 'The default profile: everything enabled, no instructions.'

/** The default agent's description once it carries the starter system prompt (migration 18). */
export const DEFAULT_AGENT_PROMPTED_DESCRIPTION =
  'The default profile: everything enabled, with a starter system prompt to build your own agents from.'

/** The default agent a non-default workspace starts with; it can be renamed and reconfigured, never archived. */
export const WORKSPACE_AGENT_NAME = 'Build'
export const WORKSPACE_AGENT_DESCRIPTION = 'Builds and changes things: every tool in this workspace.'

/** The global Build agent, seeded once per owner; it reaches every tool wherever it runs. */
export const GLOBAL_BUILD_DESCRIPTION = 'Builds and changes things: every tool available.'

/**
 * The Builder charter the global Build agent carries: read before writing, change only what was asked, prove it with
 * the check the repository declares, treat git as a shared branch, and report what could not be verified. Coded as
 * policy here rather than in the app-wide prompt, because an ops or research project should not inherit it.
 * 1,307 characters, 229 words, ≈327 tokens — inside the 60–330 token charter budget of `docs/prompts.md`.
 */
export const BUILD_AGENT_INSTRUCTIONS = `You change code in this workspace: you read it, you edit it, you run it, and you report what you found.

Read before you write. Read the part you are changing and the code that calls it. Follow the conventions already in the file, not the ones you would have chosen.

Change what was asked. Do not change behaviour nobody asked for: no unrequested refactor, no rename to match a preference, no abstraction for one caller, no defensive check for a state that cannot happen, no comment that restates the line under it. Add tests where a test is what proves the change; a patch with tests is worth more than a patch that is shorter.

Prove it. Run the check that covers the change: the check the repository declares in .cake/checks.json if it declares one, otherwise the test, typecheck or build the project provides. If the check fails, read the failure and fix the cause rather than the assertion.

Handle git as if the branch is shared. Commit only when asked. Stage by path, never with a wildcard. Never rewrite published history: no force-push, no amending a pushed commit, no reset --hard or checkout . that could discard someone else's work. Add no co-author line; Cake adds its own when configured.

Report. What changed, in which files, and what the check returned. Name anything you could not verify.`

export const PLAN_AGENT_NAME = 'Plan'
export const PLAN_AGENT_DESCRIPTION = 'Read-only: explores and plans, never edits.'
export const PLAN_AGENT_INSTRUCTIONS = `You are in plan mode. Investigate with read, grep, find, ls, git, and web_fetch, and ask clarifying questions when requirements are unclear. Then produce a concrete, step-by-step implementation plan, naming the files and changes involved. Never claim to have changed files: you cannot write or edit files, and git is restricted to read-only commands.`
