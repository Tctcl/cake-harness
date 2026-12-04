import { posix } from 'node:path'

import { AppError } from '../errors.js'

/**
 * Where every project lives. The same constant `execution-env.ts` falls back to and the snapshot store stores, named
 * here once so a project folder and a workspace path cannot drift apart.
 */
export const WORKSPACE_ROOT = '/home/dev/workspace'

/** A project slug is a folder name, so it keeps to what a URL and a shell handle without quoting. */
const SLUG = /[^a-z0-9]+/g

/**
 * The slug a name becomes: lowercase, one dash per run of anything else, and never empty. A name made only of
 * punctuation has no slug, which is a refusal rather than an empty folder the user never sees.
 */
export const slugify = (name: string): string => {
  const slug = name.toLowerCase().replace(SLUG, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
  if (slug === '') {
    throw new AppError('the name has no letters or digits to build a folder from', {
      statusCode: 400,
      code: 'PROJECT_SLUG_INVALID',
    })
  }

  return slug
}

/** Whether `candidate` is `root` or below it, compared as paths rather than as text. */
const isInside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(root === '/' ? '/' : `${root}/`)

/**
 * A folder relative to any working root, as the absolute path the place sees, with an area's path appended when one is
 * named. `undefined` when the result would leave the root: a folder is a conversation's default directory, so a path
 * escaping it would make every tool relative to something the user never named.
 *
 * An empty folder is the root itself, which is what a project that *is* the environment's folder resolves to.
 */
export const pathWithin = (root: string, folder: string, areaPath?: string | undefined): string | undefined => {
  const base = posix.resolve(root)
  const relative = folder.trim()
  if (posix.isAbsolute(relative)) return undefined
  const resolved = posix.resolve(base, relative)
  if (!isInside(base, resolved)) return undefined
  if (areaPath === undefined || areaPath.trim() === '') return resolved
  const deeper = posix.resolve(resolved, areaPath)

  return isInside(resolved, deeper) ? deeper : undefined
}

/**
 * An environment-relative folder as the absolute path the container sees. `undefined` when it would leave the workspace:
 * a folder is the conversation's default directory, so a path escaping the workspace would make every tool relative to
 * something the user never named.
 */
export const projectPath = (folder: string): string | undefined => {
  const relative = folder.trim()
  if (relative === '' || posix.isAbsolute(relative)) return undefined
  const resolved = posix.resolve(WORKSPACE_ROOT, relative)

  return isInside(WORKSPACE_ROOT, resolved) && resolved !== WORKSPACE_ROOT ? resolved : undefined
}

/** Where a conversation works: the project folder, with an area's path appended when it names one. */
export const conversationPath = (
  folder: string,
  areaPath?: string | undefined,
): string | undefined => {
  const base = projectPath(folder)
  if (base === undefined) return undefined
  if (areaPath === undefined || areaPath.trim() === '') return base
  const resolved = posix.resolve(base, areaPath)

  return isInside(base, resolved) ? resolved : undefined
}
