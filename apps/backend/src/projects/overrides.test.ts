import { describe, expect, it } from 'vitest'

import { availableInProject, isProjectOwned, NO_EXCLUSIONS, visibleInProject } from './overrides.js'

/** Four rows cover the whole table: a shared one, an excluded shared one, a project's own, and another project's. */
const shared = { id: 'shared', projectId: null }
const ownA = { id: 'own-a', projectId: 'project-a' }
const ownB = { id: 'own-b', projectId: 'project-b' }
const excluded = new Set(['shared'])

describe('project overrides', () => {
  it('tells a project-owned row from a shared one', () => {
    expect(isProjectOwned(shared)).toBe(false)
    expect(isProjectOwned(ownA)).toBe(true)
  })

  it('offers every shared row to a project that excluded none of them', () => {
    expect(availableInProject(shared, 'project-a', new Set())).toBe(true)
    expect(availableInProject(shared, null, new Set())).toBe(true)
  })

  it('withholds a shared row the project excluded — but not from a thread filed under no project', () => {
    expect(availableInProject(shared, 'project-a', excluded)).toBe(false)
    // No project means no project's opinion: the thread sees the owner-wide catalogue as it is.
    expect(availableInProject(shared, null, excluded)).toBe(true)
  })

  it('offers a project-owned row only inside that project, excluded set or not', () => {
    expect(availableInProject(ownA, 'project-a', excluded)).toBe(true)
    expect(availableInProject(ownA, 'project-a', new Set())).toBe(true)
    expect(availableInProject(ownA, 'project-b', new Set())).toBe(false)
    expect(availableInProject(ownA, null, new Set())).toBe(false)
    expect(availableInProject(ownB, 'project-a', new Set())).toBe(false)
  })

  it('filters a whole list by the same rule, which is what a turn and a page both read', () => {
    const all = [shared, ownA, ownB]

    expect(visibleInProject(all, 'project-a', excluded)).toEqual([ownA])
    expect(visibleInProject(all, 'project-a', NO_EXCLUSIONS.skills)).toEqual([shared, ownA])
    expect(visibleInProject(all, 'project-b', NO_EXCLUSIONS.skills)).toEqual([shared, ownB])
    expect(visibleInProject(all, null, NO_EXCLUSIONS.skills)).toEqual([shared])
  })
})
