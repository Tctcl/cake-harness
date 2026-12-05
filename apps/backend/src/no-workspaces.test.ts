import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { workspaceRemovalMigration } from './storage/postgres/workspace-removal-migration.js'
import { createSchema } from './storage/postgres/schema.js'

/**
 * Workspaces are gone ([#135](https://github.com/Tctcl/cake-harness/issues/135)). Projects are top-level, agents are
 * global (`agents.project_id IS NULL`) or owned by one project, and a conversation runs where its project — or, with no
 * project, the environment it names — says it does. Only the *entity* is retired: "a workspace file" still means a file
 * in the container's folder (`/home/dev/workspace`), which is why this looks for identifiers, routes, tables and file
 * names rather than for the word.
 *
 * Tests are not scanned: proving a route answers `404` means naming it. The migration history is exempt because a
 * released migration is never edited, and the pre-47 seed constants name the rows version 47 converts.
 */
const APPS = fileURLToPath(new URL('../..', import.meta.url))
const HERE = fileURLToPath(new URL('.', import.meta.url))
const REPO = fileURLToPath(new URL('../../..', import.meta.url))

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo'])

const EXEMPT = new Set([
  'backend/src/storage/postgres/schema.ts',
  'backend/src/storage/postgres/workspace-removal-migration.ts',
  'backend/src/agents/defaults.ts',
  'backend/src/agents/global-defaults.ts',
])

/** Everything the product must no longer carry. Substrings, so `workspaceId` also catches `call.workspaceId`. */
const RETIRED = [
  '/workspaces',
  'routes/workspaces',
  'workspaceId',
  'workspace_id',
  'WorkspaceRepository',
  'workspace-repository',
  'WorkspaceWindow',
  'workspace-groups',
  'WorkspaceApi',
  'workspaceApi',
  'workspaceChoices',
  'WORKSPACE_NOT_FOUND',
  'WORKSPACE_IN_USE',
  'WORKSPACE_ARCHIVED',
  'WORKSPACE_IMMUTABLE',
  'WORKSPACE_NOT_ARCHIVED',
  'AGENT_WORKSPACE_MISMATCH',
  'workspace_environments',
  'workspace_mcp_servers',
  'workspace_skills',
  'workspace_tools',
  'workspace_budgets',
]

const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sources(path)
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return []

    return [path]
  })

const relativeTo = (path: string, root: string): string =>
  path
    .slice(root.length)
    .replace(/^[\\/]/, '')
    .replaceAll('\\', '/')

const productSources = sources(APPS).filter((path) => !EXEMPT.has(relativeTo(path, APPS)))

describe('no workspaces', () => {
  it('carries no workspace identifier, table or route in the product sources', () => {
    const offenders = productSources.flatMap((path) => {
      const text = readFileSync(path, 'utf8')
      const found = RETIRED.filter((token) => text.includes(token))

      return found.length === 0 ? [] : [`${relativeTo(path, APPS)}: ${found.join(', ')}`]
    })

    expect(offenders).toEqual([])
  })

  it('has no workspace route module, repository or view left', () => {
    expect(existsSync(join(HERE, 'routes/workspaces.ts'))).toBe(false)
    expect(existsSync(join(HERE, 'workspaces'))).toBe(false)
    expect(existsSync(join(APPS, 'frontend/src/components/workspaces'))).toBe(false)
  })

  it('registers no route under /workspaces', () => {
    const offenders = sources(join(HERE, 'routes')).filter((path) =>
      /['"`]\/workspaces?\b/.test(readFileSync(path, 'utf8')),
    )

    expect(offenders.map((path) => relativeTo(path, APPS))).toEqual([])
  })

  it('drops every workspace table in migration 47', () => {
    const schema = createSchema()
    const statements = workspaceRemovalMigration(schema).join('\n')

    expect(statements).toContain(`DROP TABLE ${schema.tables.workspaces}`)
    for (const table of ['workspaceSkills', 'workspaceMcpServers', 'workspaceBudgets', 'workspaceTools'] as const) {
      expect(statements).toContain(`DROP TABLE ${schema.tables[table]}`)
    }
    expect(statements).toContain(`ALTER TABLE ${schema.tables.projects} DROP COLUMN workspace_id`)
    expect(statements).toContain(`ALTER TABLE ${schema.tables.agents} DROP COLUMN workspace_id`)
    expect(statements).toContain(`ALTER TABLE ${schema.tables.chatThreads} DROP COLUMN workspace_id`)
  })

  it('keeps no workspace page in the docs', () => {
    expect(existsSync(join(REPO, 'docs/workspaces.md'))).toBe(false)

    const linking = markdownFiles(join(REPO, 'docs'))
      .concat([join(REPO, 'README.md'), join(REPO, 'AGENTS.md')])
      .filter((path) => readFileSync(path, 'utf8').includes('docs/workspaces.md'))

    expect(linking).toEqual([])
  })
})

function markdownFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : markdownFiles(path)

    return entry.name.endsWith('.md') ? [path] : []
  })
}
