import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import type { EnvironmentRepository } from '../environments/environment-repository.js'

import type { ProjectToolTarget, ProjectToolsPort } from '../capabilities/project-tools.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'
import { AppError } from '../errors.js'
import type { LiveActivity } from '../live-activity.js'
import type { TodoItem } from '../threads/conversation-todos.js'
import type { ChatThread, ThreadRepository, ThreadTarget } from '../threads/thread-repository.js'
import { pathWithin, slugify } from './folder.js'
import { instructionDirectories, readInstructions } from './instructions.js'
import type { ThreadPlaceSources } from '../environments/thread-environment.js'
import { threadPlaceOf } from '../environments/thread-environment.js'
import type { ItemFilter, ItemInput, ItemPatch, ProjectItem, ProjectItemRepository } from './item-repository.js'
import { ITEM_LIST_LIMIT } from './item-repository.js'
import { buildOverview, type ProjectOverview } from './overview.js'
import type {
  AreaInput,
  Project,
  ProjectArea,
  ProjectInput,
  ProjectPatch,
  ProjectRepository,
} from './project-repository.js'
import {
  assertWritable,
  folderState,
  provisionPlan,
  runProvision,
  type ProvisionMode,
} from './provision.js'

/** What a new project needs beyond its row: how its folder comes to exist. */
export interface CreateProjectRequest extends ProjectInput {
  readonly mode: ProvisionMode
  /** An optional first area, e.g. `apps/backend` in a monorepo. */
  readonly areaHint?: string | undefined
}

/** Where a conversation works, and what it is about: the one read the cwd seam and the reminder both make. */
export interface ConversationLocation {
  readonly project: Project
  /** The project's own folder, absolute; the instruction files at the root are read from here. */
  readonly root: string
  /** The absolute directory its tools start in: the project folder, with the area's path appended. */
  readonly path: string
  /** The area's path inside the project, when the conversation names an area with one. */
  readonly areaPath: string | null
}

export interface ProjectApiOptions {
  readonly ownerId: string
  readonly projects: ProjectRepository
  readonly items: ProjectItemRepository
  readonly threads: Pick<ThreadRepository, 'find' | 'findByConversation'>
  /** Every conversation filed under one project: the overview's left column. */
  readonly threadsOfProject: (projectId: string) => Promise<ChatThread[]>
  readonly agentName: (id: string) => Promise<string | undefined>
  /** The conversation's live document, when the harness can answer for it. */
  readonly activityOf: (conversationId: number) => Promise<LiveActivity>
  readonly todosOf: (conversationId: number) => Promise<readonly TodoItem[]>
  readonly delegationsOf: (threadId: string) => Promise<readonly DelegationRecord[]>
  /**
   * A shell in an environment, without a conversation: provisioning happens before the first thread exists. An
   * environment that is unknown answers `undefined`, which every mode refuses.
   */
  readonly openForEnvironment: (environmentId: string, context: Context) => Promise<ExecutionEnv | undefined>
  /** The environment a conversation's tools would use, for reading its repository's instruction files. */
  readonly openForConversation: (
    conversationId: number,
    cwd: string,
    context: Context,
  ) => Promise<ExecutionEnv | undefined>
  /** The environments a project may name, and the place a conversation's environment is read from. */
  readonly environments: Pick<EnvironmentRepository, 'find'>
  readonly githubToken: () => Promise<string | undefined>
  readonly context: Context
}

/** The projects half of the Agent: what the routes, the cwd seam, the reminder and the tools all ask for. */
export interface ProjectApi {
  list(query?: { readonly archived?: boolean | undefined }): Promise<Project[]>
  find(id: string): Promise<Project | undefined>
  /** Rewrite the sidebar order, top first: the ids must be exactly the owner's live projects. */
  reorder(ids: readonly string[]): Promise<Project[]>
  create(input: CreateProjectRequest): Promise<Project>
  update(id: string, patch: ProjectPatch): Promise<Project | undefined>
  archive(id: string): Promise<Project | undefined>
  restore(id: string): Promise<Project | undefined>
  areas(projectId: string): Promise<ProjectArea[]>
  createArea(projectId: string, input: AreaInput): Promise<ProjectArea>
  updateArea(projectId: string, areaId: string, patch: Partial<AreaInput>): Promise<ProjectArea | undefined>
  removeArea(projectId: string, areaId: string): Promise<boolean>
  items(projectId: string, filter?: ItemFilter): Promise<ProjectItem[]>
  addItem(projectId: string, input: ItemInput): Promise<ProjectItem>
  updateItem(projectId: string, itemId: string, patch: ItemPatch): Promise<ProjectItem | undefined>
  removeItem(projectId: string, itemId: string): Promise<boolean>
  overview(projectId: string): Promise<ProjectOverview | undefined>
  /** Where one conversation works in its project, or `undefined` when it is in no project. */
  locationOf(thread: Pick<ChatThread, 'projectId' | 'areaId'>): Promise<ConversationLocation | undefined>
  /** The reminder section carrying the repository's own instruction files, for one conversation. */
  instructionsFor(conversationId: number, threadId: string | undefined): Promise<string | undefined>
  /** The tools' port: the same rows, narrowed to what a model may do from inside a conversation. */
  readonly tools: ProjectToolsPort
}

/** The area path a hint names, e.g. `apps/backend`; an empty hint is no area at all. */
const hintPath = (hint: string | undefined): string | undefined => {
  const path = (hint ?? '').trim().replace(/^\.?\/+/, '').replace(/\/+$/, '')

  return path === '' ? undefined : path
}

const idleActivity = (): LiveActivity => ({
  blocks: [],
  tools: [],
  turns: 0,
  compacting: 0,
  failure: null,
})

const itemMissing = (id: string): AppError =>
  new AppError(`the item ${id} does not exist in this project`, {
    statusCode: 404,
    code: 'PROJECT_ITEM_NOT_FOUND',
  })

const noEnvironment = (): AppError =>
  new AppError('a new project needs an environment to hold its repository', {
    statusCode: 409,
    code: 'PROJECT_NEEDS_ENVIRONMENT',
  })

const folderEscapes = (): AppError =>
  new AppError('the project folder would sit outside the environment', {
    statusCode: 400,
    code: 'PROJECT_FOLDER_INVALID',
  })

/**
 * The project half of where a conversation works: the same resolver the cwd seam uses, narrowed to conversations that
 * are about a project. Exported so the reminder reads a project's root without opening its environment.
 */
export const conversationLocation = async (
  sources: ThreadPlaceSources,
  thread: Pick<ChatThread, 'projectId' | 'areaId' | 'environmentId'>,
): Promise<ConversationLocation | undefined> => {
  const place = await threadPlaceOf(sources, thread)
  if (place?.project === undefined) return undefined

  return { project: place.project, root: place.root, path: place.path, areaPath: place.areaPath }
}

/**
 * The project and area a new conversation is filed under. Two ids that do not belong together are refused here rather
 * than stored, because every later read — the cwd seam, the reminder, the tools — trusts the pair.
 */
export const projectBinding = async (
  projects: Pick<ProjectRepository, 'find' | 'findArea'>,
  target: ThreadTarget,
  input: { readonly projectId?: string | undefined; readonly areaId?: string | undefined },
): Promise<ThreadTarget> => {
  if (input.projectId === undefined) {
    return { ...target, projectId: null, areaId: null }
  }
  const project = await projects.find(input.projectId)
  if (project === undefined) {
    throw new AppError('the project does not exist', {
      statusCode: 404,
      code: 'PROJECT_NOT_FOUND',
    })
  }
  if (project.archivedAt !== null) {
    throw new AppError('the project is archived', { statusCode: 409, code: 'PROJECT_ARCHIVED' })
  }
  if (input.areaId === undefined) return { ...target, projectId: project.id, areaId: null }
  const area = await projects.findArea(input.areaId)
  if (area === undefined || area.projectId !== project.id) {
    throw new AppError('the area does not exist in this project', {
      statusCode: 404,
      code: 'PROJECT_AREA_NOT_FOUND',
    })
  }

  return { ...target, projectId: project.id, areaId: area.id }
}

export const createProjectApi = (options: ProjectApiOptions): ProjectApi => {
  const { projects, items, ownerId } = options

  const requireProject = async (id: string): Promise<Project> => {
    const project = await projects.find(id)
    if (project === undefined) {
      throw new AppError('the project does not exist', { statusCode: 404, code: 'PROJECT_NOT_FOUND' })
    }

    return project
  }

  /**
   * Where a conversation works: its project's folder, then its area's path.
   */
  const locationOf = (
    thread: Pick<ChatThread, 'projectId' | 'areaId' | 'environmentId'>,
  ): Promise<ConversationLocation | undefined> =>
    conversationLocation({ projects, environments: options.environments }, thread)

  const toolTargetOf = async (conversationId: number): Promise<ProjectToolTarget | undefined> => {
    const thread = await options.threads.findByConversation(conversationId)
    if (thread === undefined) return undefined
    const location = await locationOf(thread)
    if (location === undefined) return undefined
    const area = await projects.areaOf(thread.areaId)
    const areas = await projects.areas(location.project.id)

    return {
      projectId: location.project.id,
      projectName: location.project.name,
      folder: location.project.folder,
      areaSlug: area?.slug ?? null,
      areas: areas.map((candidate) => ({ slug: candidate.slug, name: candidate.name, path: candidate.path })),
      threadId: thread.id,
    }
  }

  const tools: ProjectToolsPort = {
    targetOf: toolTargetOf,
    list(projectId, filter) {
      return items.list(projectId, filter)
    },
    areas(projectId) {
      return projects.areas(projectId)
    },
    add(projectId, input) {
      return items.create(projectId, input)
    },
    async update(projectId, itemId, patch) {
      const item = await items.update(projectId, itemId, patch)
      if (item === undefined) throw itemMissing(itemId)

      return item
    },
    async link(projectId, itemId, threadId) {
      const item = await items.update(projectId, itemId, { threadId })
      if (item === undefined) throw itemMissing(itemId)

      return item
    },
    record(projectId, input) {
      return items.record(projectId, {
        kind: input.kind,
        title: input.title,
        status: input.status,
        ...(input.body === undefined ? {} : { body: input.body }),
        ...(input.areaId === undefined ? {} : { areaId: input.areaId }),
        ...(input.externalUrl === undefined ? {} : { externalUrl: input.externalUrl }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      })
    },
  }

  return {
    tools,

    list(query) {
      return projects.list(ownerId, { archived: query?.archived })
    },

    reorder(ids) {
      return projects.reorder(ownerId, ids)
    },

    find(id) {
      return projects.find(id)
    },

    /**
     * A project is provisioned before its row exists, so a clone that fails leaves nothing behind that points at a folder
     * which is not there. The folder is the slug, computed once and handed to both the provisioner and the insert.
     */
    async create(input) {
      // A project lives in a place, so it names one before anything is created: no environment is nothing to clone into.
      const requested = input.environmentId ?? undefined
      const environment = requested === undefined ? undefined : await options.environments.find(requested)
      if (environment === undefined) throw noEnvironment()
      const folder = slugify(input.slug ?? input.name)
      const location = pathWithin(environment.folder, folder)
      if (location === undefined) throw folderEscapes()
      const plan = provisionPlan(input.mode, {
        folder: location,
        remoteUrl: input.remoteUrl,
        defaultBranch: input.defaultBranch ?? 'main',
      })
      const env = await options.openForEnvironment(environment.id, options.context)
      if (env === undefined) throw noEnvironment()
      assertWritable(input.mode, await folderState(env, location, options.context))
      await runProvision(env, plan, plan.needsToken ? await options.githubToken() : undefined, options.context)
      const project = await projects.create(ownerId, { ...input, environmentId: environment.id })
      const hint = hintPath(input.areaHint)
      if (hint !== undefined) {
        await projects.createArea(project.id, { name: lastSegment(hint), slug: lastSegment(hint), path: hint })
          .catch((error: unknown) => {
            // The project is real and clones fine; an area name that clashes is not worth losing it over.
            if (isUniqueViolation(error)) return
            throw error
          })
      }

      return project
    },

    update(id, patch) {
      return projects.update(id, patch)
    },

    archive(id) {
      return projects.archive(id)
    },

    restore(id) {
      return projects.restore(id)
    },

    async areas(projectId) {
      await requireProject(projectId)

      return projects.areas(projectId)
    },

    async createArea(projectId, input) {
      await requireProject(projectId)

      return projects.createArea(projectId, input)
    },

    async updateArea(projectId, areaId, patch) {
      await projects.requireArea(projectId, areaId)

      return projects.updateArea(areaId, patch)
    },

    async removeArea(projectId, areaId) {
      await projects.requireArea(projectId, areaId)

      return (await projects.removeArea(areaId)) !== undefined
    },

    async items(projectId, filter) {
      await requireProject(projectId)

      return items.list(projectId, { ...filter, limit: filter?.limit ?? ITEM_LIST_LIMIT })
    },

    addItem(projectId, input) {
      return items.create(projectId, input)
    },

    updateItem(projectId, itemId, patch) {
      return items.update(projectId, itemId, patch)
    },

    removeItem(projectId, itemId) {
      return items.remove(projectId, itemId)
    },

    async overview(projectId) {
      const project = await projects.find(projectId)
      if (project === undefined) return undefined
      const [areas, threads, projectItems] = await Promise.all([
        projects.areas(projectId),
        options.threadsOfProject(projectId),
        items.list(projectId),
      ])
      const agentIds = new Set([
        ...threads.map((thread) => thread.agentId),
        ...projectItems.flatMap((item) => item.createdByAgentId === null ? [] : [item.createdByAgentId]),
      ])
      const agentNames = new Map<string, string>()
      for (const id of agentIds) {
        const name = await options.agentName(id)
        if (name !== undefined) agentNames.set(id, name)
      }
      const activity = new Map<string, LiveActivity>()
      const todos = new Map<string, readonly TodoItem[]>()
      const delegations = new Map<string, readonly DelegationRecord[]>()
      for (const thread of threads) {
        // One conversation whose live document cannot be read is idle, not fatal: the overview is a page, not a turn.
        const key = String(thread.durableConversationId)
        activity.set(key, await options.activityOf(thread.durableConversationId).catch(idleActivity))
        todos.set(key, await options.todosOf(thread.durableConversationId).catch(() => []))
        delegations.set(thread.id, await options.delegationsOf(thread.id).catch(() => []))
      }

      return buildOverview({
        project: {
          id: project.id,
          name: project.name,
          folder: project.folder,
          remoteUrl: project.remoteUrl,
          defaultBranch: project.defaultBranch,
        },
        areas,
        threads,
        items: projectItems,
        agentNames,
        activity,
        todos,
        delegations,
      })
    },

    locationOf,

    /**
     * The instruction files of the repository this conversation works in: the project root first, then the area's path
     * when it names one, so the nearer file applies on top. A conversation with no project reads the environment's root,
     * which is where a folder a person cloned by hand sits.
     */
    async instructionsFor(conversationId, threadId) {
      const thread = threadId === undefined ? undefined : await options.threads.find(threadId)
      const place = thread === undefined
        ? undefined
        : await threadPlaceOf({ projects, environments: options.environments }, thread)
      // A conversation with no place reads nothing: there is no folder it could call its own.
      if (place === undefined) return undefined
      const env = await options.openForConversation(conversationId, place.path, options.context)
      if (env === undefined) return undefined
      const read = await readInstructions(
        env,
        instructionDirectories(place.root, place.areaPath ?? undefined),
        options.context,
      )

      return read.section
    },
  }
}

/** The last segment of a hinted path: `apps/backend` names its area `backend`. */
const lastSegment = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'
