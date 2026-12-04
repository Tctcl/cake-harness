/**
 * The places a conversation runs in. An environment is its own row: a kind, a working folder, the container Cake
 * provisions from an image, and the projects that name it. A conversation inherits one from its project, or names one
 * for itself when it has no project.
 */

import { request } from './http.ts'

export type ToolKind = 'apt' | 'npm'

export interface DesiredTool {
  readonly kind: ToolKind
  readonly name: string
  readonly version: string
}

export interface ToolReport {
  readonly id: string
  readonly version: string
  readonly kind?: ToolKind
  readonly name?: string
  readonly status?: 'installed' | 'failed' | 'missing'
  readonly error?: string
  readonly path: string | null
  readonly source: 'image' | 'installed'
}

export interface ReportedEnvironmentState {
  readonly reportedAt: string | null
  readonly state: { readonly tools: readonly ToolReport[] } | null
}

/** The kinds of place there are. Only the container Cake provisions exists yet; registered hosts are #124. */
export type EnvironmentKind = 'docker-container'

export interface EnvironmentProject {
  readonly id: string
  readonly name: string
}

export interface DevEnvironment {
  readonly id: string
  readonly name: string
  readonly kind: EnvironmentKind
  /** The working root on that place; a project's folder and a conversation's cwd are resolved inside it. */
  readonly folder: string
  /** The image the container is created from, e.g. `node:26`. */
  readonly image: string
  readonly tooling: readonly DesiredTool[]
  /** The running container, or null until it is first started. */
  readonly containerId: string | null
  /** The stable host port assigned to this environment's SSH service. */
  readonly sshPort: number
  readonly createdAt: string
  readonly updatedAt: string
}

export type EnvironmentStatus = 'running' | 'restarting' | 'stopped' | 'missing'

export interface EnvironmentDetail extends DevEnvironment {
  readonly status: EnvironmentStatus
}

export interface ContainerMetrics {
  readonly cpuPercent: number
  readonly memoryUsedBytes: number
  readonly memoryLimitBytes: number
  readonly networkReceiveBytes: number
  readonly networkTransmitBytes: number
  readonly blockReadBytes: number
  readonly blockWriteBytes: number
}

export interface SshAccess {
  readonly command: string
  readonly host: string
  readonly port: number
  readonly user: string
  readonly running: boolean
}

export interface ListeningPort {
  readonly port: number
  readonly command: string
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** One environment in the list, with the projects that name it: the settings list shows both. */
export interface EnvironmentListing extends DevEnvironment {
  readonly projects: readonly EnvironmentProject[]
}

/** Every environment of this install, most recently changed first. */
export const listEnvironments = async (): Promise<EnvironmentListing[]> =>
  (await request<{ environments: EnvironmentListing[] }>('/environments')).environments

/** A new place starts stopped: its container is created by the first start, not by the row. */
export const createEnvironment = async (
  input: { readonly name: string; readonly folder?: string },
): Promise<DevEnvironment> => await request<DevEnvironment>('/environments', json('POST', input))

/** Refused while a project names it, which is the `ENVIRONMENT_IN_USE` conflict. */
export const deleteEnvironment = async (environmentId: string): Promise<void> => {
  await request<void>(`/environments/${environmentId}`, { method: 'DELETE' })
}

/** The detail read answers what Docker says now, which the row alone cannot. */
export const getEnvironment = async (environmentId: string): Promise<EnvironmentDetail> =>
  await request<EnvironmentDetail>(`/environments/${environmentId}`)

/** `null` means no endpoint was published; `running` separately reports the container state. */
export const getEnvironmentSsh = async (environmentId: string): Promise<SshAccess | null> =>
  await request<SshAccess | null>(`/environments/${environmentId}/ssh`)

export const getEnvironmentState = async (environmentId: string): Promise<ReportedEnvironmentState> =>
  await request<ReportedEnvironmentState>(`/environments/${environmentId}/state`)

export const setEnvironmentTooling = async (
  environmentId: string,
  tooling: readonly DesiredTool[],
): Promise<DevEnvironment> =>
  await request<DevEnvironment>(`/environments/${environmentId}`, json('PATCH', { tooling }))

/** One line of a container's output, as the backend's log stream sends it. */
export interface ContainerLogLine {
  readonly stream: 'stdout' | 'stderr'
  readonly at: string | null
  readonly text: string
}

/** Server-Sent Events: `line` per line (the recent tail first, then live), `end` once the container stops. */
export const environmentLogsPath = (environmentId: string): string => `/environments/${environmentId}/logs`

export const getEnvironmentPorts = async (environmentId: string): Promise<ListeningPort[]> =>
  (await request<{ ports: ListeningPort[] }>(`/environments/${environmentId}/ports`)).ports

/** The image applies to the next container this environment creates; a running one keeps the image it started from. */
export const setEnvironmentImage = async (environmentId: string, image: string): Promise<DevEnvironment> =>
  await request<DevEnvironment>(`/environments/${environmentId}`, json('PATCH', { image }))

/** What a running container is using right now. `null` until the container has been sampled at least once. */
export interface EnvironmentStats {
  readonly cpuPercent: number
  readonly memoryUsed: number
  readonly memoryLimit: number
}

export const startEnvironment = async (environmentId: string): Promise<DevEnvironment> =>
  await request<DevEnvironment>(`/environments/${environmentId}/start`, { method: 'POST' })

export const stopEnvironment = async (environmentId: string): Promise<DevEnvironment> =>
  await request<DevEnvironment>(`/environments/${environmentId}/stop`, { method: 'POST' })

export const getEnvironmentMetrics = async (environmentId: string): Promise<ContainerMetrics> =>
  await request<ContainerMetrics>(`/environments/${environmentId}/metrics`)

export const getEnvironmentStats = async (environmentId: string): Promise<EnvironmentStats | null> => {
  // The compact conversation card predates the full metrics panel and uses only these three readings.
  const metrics = await getEnvironmentMetrics(environmentId)

  return {
    cpuPercent: metrics.cpuPercent,
    memoryUsed: metrics.memoryUsedBytes,
    memoryLimit: metrics.memoryLimitBytes,
  }
}
