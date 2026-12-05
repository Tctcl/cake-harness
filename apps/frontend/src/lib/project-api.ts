import type { ApprovalPolicyLayer } from './approval-policy.ts'
import { request } from './http.ts'

/**
 * Projects: what a conversation is about. One project is one git repository inside an environment, the areas
 * that label a subtree of it, and the items tracked against it — goals, backlog, ideas, notes, releases and test results
 * in one typed list. The overview is one read of all of it, because a page that has to chase six endpoints is a page that
 * shows half of itself while it loads.
 */

export const PROJECT_MODES = ['clone', 'init', 'empty'] as const
/** `clone` needs a remote, `init` starts an empty repository, `empty` adopts a folder that is already there. */
export type ProjectMode = (typeof PROJECT_MODES)[number]

export const ITEM_KINDS = ['goal', 'backlog', 'idea', 'note', 'release', 'test'] as const
export type ItemKind = (typeof ITEM_KINDS)[number]

export const ITEM_STATUSES = ['open', 'active', 'done', 'dropped', 'ok', 'failing', 'shipped'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]

/** The statuses each kind may hold; a release is only ever shipped, and a test passes or fails. */
export const STATUSES_OF: Readonly<Record<ItemKind, readonly ItemStatus[]>> = {
  goal: ['open', 'active', 'done', 'dropped'],
  backlog: ['open', 'active', 'done', 'dropped'],
  idea: ['open', 'active', 'done', 'dropped'],
  note: ['open', 'active', 'done', 'dropped'],
  release: ['shipped'],
  test: ['ok', 'failing'],
}

export interface Project {
  readonly id: string
  /** The place its conversations run in, or `null` when it names none: readable, but with environment-free tools only. */
  readonly environmentId: string | null
  readonly name: string
  readonly slug: string
  /** Where the sidebar lists it, 0 at the top. The order is arranged by dragging, not by recency. */
  readonly position: number
  /** Environment-relative: the default directory of every conversation in the project. */
  readonly folder: string
  readonly remoteUrl: string | null
  readonly defaultBranch: string
  readonly archivedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ProjectArea {
  readonly id: string
  readonly projectId: string
  readonly name: string
  readonly slug: string
  /** Relative to the project's folder. */
  readonly path: string
  readonly createdAt: string
}

export interface ProjectItem {
  readonly id: string
  readonly projectId: string
  readonly areaId: string | null
  readonly kind: ItemKind
  readonly status: ItemStatus
  readonly title: string
  readonly body: string
  readonly threadId: string | null
  readonly externalUrl: string | null
  readonly metadata: Readonly<Record<string, unknown>>
  readonly createdByAgentId: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly closedAt: string | null
}

/** One item as the overview shows it: the two names it would otherwise have to look up per row. */
export interface OverviewItem {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly status: string
  readonly areaName: string | null
  readonly externalUrl: string | null
  readonly createdBy: string | null
  readonly createdAt: string
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface OverviewConversation {
  readonly threadId: string
  readonly title: string | null
  readonly agentName: string
  readonly areaName: string | null
  readonly status: 'idle' | 'running' | 'waiting'
  readonly lastActivityAt: string
  readonly todos: { readonly done: number; readonly total: number }
  readonly subagents: { readonly running: number; readonly total: number }
}

export interface ProjectOverview {
  readonly project: {
    readonly id: string
    readonly name: string
    readonly folder: string
    readonly remoteUrl: string | null
    readonly defaultBranch: string
    readonly areaCount: number
  }
  readonly conversations: readonly OverviewConversation[]
  readonly items: {
    readonly goals: readonly OverviewItem[]
    readonly backlog: readonly OverviewItem[]
    readonly ideas: readonly OverviewItem[]
    readonly notes: readonly OverviewItem[]
    readonly releases: readonly OverviewItem[]
    readonly tests: readonly OverviewItem[]
  }
  readonly areas: readonly ProjectArea[]
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const listProjects = async (archived = false): Promise<Project[]> =>
  (
    await request<{ projects: Project[] }>(`/projects${archived ? '?archived=true' : ''}`)
  ).projects

export const createProject = async (input: {
  readonly name: string
  readonly slug?: string
  readonly mode: ProjectMode
  readonly remoteUrl?: string
  readonly defaultBranch?: string
  readonly areaHint?: string
  /** The environment to clone into: a project has nowhere to run without one. */
  readonly environmentId: string
}): Promise<Project> => await request<Project>('/projects', json('POST', input))

/** Point a project at an environment, or at none; the folder stays where the clone already is. */
export const updateProject = async (
  projectId: string,
  patch: {
    readonly name?: string
    readonly environmentId?: string | null
    readonly approvalPolicy?: ApprovalPolicyLayer
  },
): Promise<Project> => await request<Project>(`/projects/${projectId}`, json('PATCH', patch))

/** Rewrite the sidebar's order, top first. The ids have to be exactly the live projects. */
export const reorderProjects = async (ids: readonly string[]): Promise<Project[]> =>
  (
    await request<{ projects: Project[] }>('/projects/order', json('PUT', { order: ids }))
  ).projects

export const archiveProject = async (projectId: string): Promise<Project> =>
  await request<Project>(`/projects/${projectId}/archive`, json('POST', {}))

export const restoreProject = async (projectId: string): Promise<Project> =>
  await request<Project>(`/projects/${projectId}/restore`, json('POST', {}))

export const readProjectOverview = async (projectId: string): Promise<ProjectOverview> =>
  await request<ProjectOverview>(`/projects/${projectId}/overview`)

export const listProjectAreas = async (projectId: string): Promise<ProjectArea[]> =>
  (await request<{ areas: ProjectArea[] }>(`/projects/${projectId}/areas`)).areas

export const createProjectArea = async (
  projectId: string,
  input: { readonly name: string; readonly path?: string },
): Promise<ProjectArea> => await request<ProjectArea>(`/projects/${projectId}/areas`, json('POST', input))

export const removeProjectArea = async (projectId: string, areaId: string): Promise<void> => {
  await request<void>(`/projects/${projectId}/areas/${areaId}`, { method: 'DELETE' })
}

export const addProjectItem = async (
  projectId: string,
  input: {
    readonly kind: ItemKind
    readonly title: string
    readonly body?: string
    readonly areaId?: string | null
    readonly externalUrl?: string | null
    readonly metadata?: Readonly<Record<string, unknown>>
  },
): Promise<ProjectItem> => await request<ProjectItem>(`/projects/${projectId}/items`, json('POST', input))

export const updateProjectItem = async (
  projectId: string,
  itemId: string,
  patch: { readonly status?: ItemStatus; readonly title?: string },
): Promise<ProjectItem> =>
  await request<ProjectItem>(`/projects/${projectId}/items/${itemId}`, json('PATCH', patch))

export const removeProjectItem = async (projectId: string, itemId: string): Promise<void> => {
  await request<void>(`/projects/${projectId}/items/${itemId}`, { method: 'DELETE' })
}
