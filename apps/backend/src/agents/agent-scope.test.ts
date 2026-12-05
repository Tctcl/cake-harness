import { describe, expect, it } from 'vitest'

import { agentInScope, effectiveGrants, isGlobalAgent } from './agent-scope.js'

const globalAgent = { projectId: null }
const projectAgent = { projectId: 'project-a' }
const otherProjectAgent = { projectId: 'project-b' }

const inProjectA = { projectId: 'project-a' }
const inNoProject = { projectId: undefined }

describe('agent scope', () => {
  it('reads a profile with no project as a global definition', () => {
    expect(isGlobalAgent(globalAgent)).toBe(true)
    expect(isGlobalAgent(projectAgent)).toBe(false)
  })

  it('lets a project see its own profiles and every global one, never another project’s', () => {
    expect(agentInScope(globalAgent, inProjectA)).toBe(true)
    expect(agentInScope(projectAgent, inProjectA)).toBe(true)
    expect(agentInScope(otherProjectAgent, inProjectA)).toBe(false)
  })

  it('answers a thread filed under no project with the global profiles only', () => {
    expect(agentInScope(globalAgent, inNoProject)).toBe(true)
    expect(agentInScope(projectAgent, inNoProject)).toBe(false)
  })

  it('intersects a global grant with what the project links', () => {
    // A global profile carries grants no single project is guaranteed to link.
    expect(effectiveGrants(globalAgent, ['read', 'bash', 'web_fetch'], ['read', 'web_fetch'])).toEqual([
      'read',
      'web_fetch',
    ])
    expect(effectiveGrants(globalAgent, ['read'], [])).toEqual([])
  })

  it('leaves a project-owned grant alone: its project already bounded it when it was written', () => {
    expect(effectiveGrants(projectAgent, ['read', 'bash'], ['read'])).toEqual(['read', 'bash'])
  })
})
