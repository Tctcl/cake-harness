import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Cake is single-user. The types no longer carry a role, a permission or a switch, but a stray identifier would still
 * tell whoever reads the code that they exist — so this reads the sources the way a reviewer would.
 *
 * `apps/` is the whole product: backend, frontend and agent. `storage/postgres/schema.ts` is the one exception, because
 * the migration history has to name what it created and what it later dropped.
 */
const APPS = fileURLToPath(new URL('../..', import.meta.url))
const HERE = fileURLToPath(new URL('.', import.meta.url))

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.turbo'])
const EXEMPT = new Set(['backend/src/storage/postgres/schema.ts'])

/** Everything the product must no longer say. Substrings, so `roleId` also catches `RoleId`. */
const RETIRED = [
  'singleUser',
  'single_user',
  'assertCan',
  'grantsAll',
  'grants_all',
  'roleId',
  'role_id',
  'roleName',
  'users.manage',
  'roles.manage',
  'settings.manage',
  'ALL_PERMISSIONS',
  'PermissionRepository',
]

const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sources(path)
    if (!/\.tsx?$/.test(entry.name)) return []

    return [path]
  })

const relativeTo = (path: string): string => path.slice(APPS.length + 1).replaceAll('\\', '/')

const productSources = sources(APPS).filter((path) => {
  // This file names them on purpose, and the schema is migration history.
  if (path.startsWith(HERE)) return false

  return !EXEMPT.has(relativeTo(path))
})

describe('a single-user install', () => {
  it('names no role, permission or single-user switch anywhere in the product', () => {
    const offenders = productSources.flatMap((path) => {
      const found = RETIRED.filter((token) => readFileSync(path, 'utf8').includes(token))

      return found.length === 0 ? [] : [`${relativeTo(path)}: ${found.join(', ')}`]
    })

    expect(offenders).toEqual([])
  })

  it('has no users or roles route left', () => {
    expect(existsSync(join(HERE, 'routes/users.ts'))).toBe(false)
    expect(existsSync(join(HERE, 'routes/roles.ts'))).toBe(false)

    const offenders = sources(join(HERE, 'routes')).filter((path) =>
      /['"]\/(?:users|roles)\b/.test(readFileSync(path, 'utf8')),
    )

    expect(offenders).toEqual([])
  })
})
