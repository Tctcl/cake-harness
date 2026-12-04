import type { EnvironmentRepository } from './environment-repository.js'
import { AppError } from '../errors.js'
import { pathWithin } from '../projects/folder.js'
import type { Project, ProjectRepository } from '../projects/project-repository.js'
import type { ChatThread } from '../threads/thread-repository.js'

/** The three columns that decide where a conversation runs: what it is about, and the place it may name itself. */
export type ThreadPlaceThread = Pick<ChatThread, 'projectId' | 'areaId' | 'environmentId'>

/** Where one conversation runs, and what its tools start in. */
export interface ThreadPlace {
  readonly environmentId: string
  /** The environment's own working root: where its container puts the person's work. */
  readonly folder: string
  /** The project's folder inside that root, or the root itself for a conversation with no project. */
  readonly root: string
  /** The directory a conversation's tools start in: `root` with the area's path appended when it names one. */
  readonly path: string
  readonly project: Project | undefined
  /** The area's path inside the project, when the conversation names an area with one. */
  readonly areaPath: string | null
}

export interface ThreadPlaceSources {
  readonly projects: Pick<ProjectRepository, 'find' | 'areaOf'>
  readonly environments: Pick<EnvironmentRepository, 'find'>
}

/**
 * Where a conversation runs. One resolver, because three readers ask: the cwd seam that opens the container, the tool
 * selection that decides whether env-backed tools exist, and the project instructions that name a folder.
 *
 * - a conversation in a project runs in the project's environment, at the project folder (plus the area's path);
 * - a project without an environment runs nowhere: it stays readable, and only environment-free tools work;
 * - a conversation with no project runs in the environment it named for itself, at that environment's root, and nowhere
 *   when it named none.
 *
 * `undefined` is "nowhere", never an error: a missing row (an archived project, a deleted environment) resolves to
 * nowhere rather than to a path the user never named.
 */
export const threadPlaceOf = async (
  sources: ThreadPlaceSources,
  thread: ThreadPlaceThread,
): Promise<ThreadPlace | undefined> => {
  const project = thread.projectId === null ? undefined : await sources.projects.find(thread.projectId)
  // A project that is gone, or one that names no place, leaves the conversation with nowhere to run.
  if (thread.projectId !== null && (project === undefined || project.environmentId === null)) return undefined
  const environmentId = project?.environmentId ?? thread.environmentId
  if (environmentId === null) return undefined
  const environment = await sources.environments.find(environmentId)
  if (environment === undefined) return undefined

  if (project === undefined) {
    return {
      environmentId: environment.id,
      folder: environment.folder,
      root: environment.folder,
      path: environment.folder,
      project: undefined,
      areaPath: null,
    }
  }

  const root = pathWithin(environment.folder, project.folder)
  if (root === undefined) return undefined
  const area = await sources.projects.areaOf(thread.areaId)
  const areaPath = area === undefined || area.path === '' ? null : area.path
  const path = pathWithin(root, '', areaPath ?? undefined)
  if (path === undefined) return undefined

  return { environmentId: environment.id, folder: environment.folder, root, path, project, areaPath }
}

/**
 * The environment a new conversation names for itself, checked before it is stored: an id that does not exist is a 404,
 * not a foreign key violation that surfaces as a 500.
 *
 * A conversation in a project names none: the project decides where its conversations run, and a second column that
 * disagreed with it would be a place the tools do not read.
 */
export const environmentBinding = async (
  environments: Pick<EnvironmentRepository, 'find'>,
  requested: string | undefined,
  projectId: string | null,
): Promise<string | null> => {
  if (projectId !== null || requested === undefined) return null
  if ((await environments.find(requested)) === undefined) {
    throw new AppError('the environment does not exist', { statusCode: 404, code: 'ENVIRONMENT_NOT_FOUND' })
  }

  return requested
}
