import { describe, expect, it } from 'vitest'

import type { DevEnvironment } from './environment-repository.js'
import { environmentBinding, threadPlaceOf } from './thread-environment.js'
import type { Project } from '../projects/project-repository.js'

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ENVIRONMENT_ID = '22222222-2222-4222-8222-222222222222'
const PROJECT_ID = '33333333-3333-4333-8333-333333333333'

const environment = (overrides: Partial<DevEnvironment> = {}): DevEnvironment => ({
  id: ENVIRONMENT_ID,
  name: 'Node',
  kind: 'docker-container',
  folder: '/home/dev/workspace',
  image: 'cake-harness/dev-env:dev',
  tooling: [],
  containerId: null,
  sshPort: 22_000,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
})

const project = (overrides: Partial<Project> = {}): Project => ({
  id: PROJECT_ID,
  position: 0,
  environmentId: ENVIRONMENT_ID,
  name: 'Chord Postgres',
  slug: 'chord-postgres',
  folder: 'chord-postgres',
  remoteUrl: null,
  defaultBranch: 'main',
  credentialId: null,
  approvalPolicy: { tools: {}, commands: [], outsideWorkspace: undefined },
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
})

/** The repositories the resolver reads, as small tables a case can name. */
const sources = (
  options: {
    readonly projects?: readonly Project[]
    readonly environments?: readonly DevEnvironment[]
    readonly areas?: readonly { readonly id: string; readonly path: string }[]
  } = {},
) => {
  const allProjects = options.projects ?? [project()]
  const allEnvironments = options.environments ?? [environment()]

  return {
    projects: {
      find: async (id: string) => allProjects.find((candidate) => candidate.id === id),
      areaOf: async (id: string | null) => {
        const found = options.areas?.find((candidate) => candidate.id === id)

        return found === undefined
          ? undefined
          : { id: found.id, projectId: PROJECT_ID, name: 'Backend', slug: 'backend', path: found.path, createdAt: new Date(0) }
      },
    },
    environments: { find: async (id: string) => allEnvironments.find((candidate) => candidate.id === id) },
  }
}

const thread = (overrides: Partial<{ projectId: string | null; areaId: string | null; environmentId: string | null }> = {}) => ({
  projectId: null,
  areaId: null,
  environmentId: null,
  ...overrides,
})

describe('threadPlaceOf', () => {
  it('runs a project’s conversation in the project’s environment, at the project folder', async () => {
    const place = await threadPlaceOf(sources(), thread({ projectId: PROJECT_ID }))

    expect(place).toMatchObject({
      environmentId: ENVIRONMENT_ID,
      folder: '/home/dev/workspace',
      root: '/home/dev/workspace/chord-postgres',
      path: '/home/dev/workspace/chord-postgres',
      areaPath: null,
    })
    expect(place?.project?.id).toBe(PROJECT_ID)
  })

  it('appends the area path inside the project folder', async () => {
    const place = await threadPlaceOf(
      sources({ areas: [{ id: 'area-1', path: 'apps/backend' }] }),
      thread({ projectId: PROJECT_ID, areaId: 'area-1' }),
    )

    expect(place).toMatchObject({
      root: '/home/dev/workspace/chord-postgres',
      path: '/home/dev/workspace/chord-postgres/apps/backend',
      areaPath: 'apps/backend',
    })
  })

  it('resolves a project folder against the environment its own folder names', async () => {
    const place = await threadPlaceOf(
      sources({ environments: [environment({ folder: '/srv/work' })] }),
      thread({ projectId: PROJECT_ID }),
    )

    expect(place).toMatchObject({ folder: '/srv/work', path: '/srv/work/chord-postgres' })
  })

  it('runs nowhere when the project names no environment', async () => {
    const place = await threadPlaceOf(
      sources({ projects: [project({ environmentId: null })] }),
      thread({ projectId: PROJECT_ID, environmentId: OTHER_ENVIRONMENT_ID }),
    )

    // The project decides for its conversations: naming an environment on the thread does not override it.
    expect(place).toBeUndefined()
  })

  it('runs a project-less conversation in the environment it named, at that environment’s root', async () => {
    const place = await threadPlaceOf(sources(), thread({ environmentId: OTHER_ENVIRONMENT_ID }))

    expect(place).toBeUndefined()

    const named = await threadPlaceOf(
      sources({ environments: [environment({ id: OTHER_ENVIRONMENT_ID, folder: '/work' })] }),
      thread({ environmentId: OTHER_ENVIRONMENT_ID }),
    )
    expect(named).toMatchObject({
      environmentId: OTHER_ENVIRONMENT_ID,
      folder: '/work',
      root: '/work',
      path: '/work',
      project: undefined,
    })
  })

  it('runs nowhere without a project and without a named environment', async () => {
    await expect(threadPlaceOf(sources(), thread())).resolves.toBeUndefined()
  })

  it('runs nowhere when the environment or the project is gone', async () => {
    await expect(threadPlaceOf(sources({ environments: [] }), thread({ environmentId: ENVIRONMENT_ID })))
      .resolves.toBeUndefined()
    await expect(threadPlaceOf(sources({ projects: [] }), thread({ projectId: PROJECT_ID }))).resolves.toBeUndefined()
  })

  it('refuses a folder that would leave the environment, and an area path that would leave the project', async () => {
    const outside = await threadPlaceOf(
      sources({ projects: [project({ folder: '../elsewhere' })] }),
      thread({ projectId: PROJECT_ID }),
    )
    expect(outside).toBeUndefined()

    const escaping = await threadPlaceOf(
      sources({ areas: [{ id: 'area-1', path: '../sibling' }] }),
      thread({ projectId: PROJECT_ID, areaId: 'area-1' }),
    )
    expect(escaping).toBeUndefined()
  })
})

describe('environmentBinding', () => {
  it('keeps the environment a project-less conversation names', async () => {
    await expect(environmentBinding(sources().environments, ENVIRONMENT_ID, null)).resolves.toBe(ENVIRONMENT_ID)
  })

  it('answers null when the conversation is in a project, which decides for itself', async () => {
    await expect(environmentBinding(sources().environments, ENVIRONMENT_ID, PROJECT_ID)).resolves.toBeNull()
    await expect(environmentBinding(sources().environments, undefined, null)).resolves.toBeNull()
  })

  it('refuses an environment that does not exist', async () => {
    await expect(environmentBinding(sources().environments, OTHER_ENVIRONMENT_ID, null))
      .rejects.toMatchObject({ code: 'ENVIRONMENT_NOT_FOUND', statusCode: 404 })
  })
})
