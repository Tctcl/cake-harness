import { describe, expect, it } from 'vitest'

import { agentInScope, effectiveGrants, isGlobalAgent } from './agent-scope.js'

const global = { workspaceId: null, projectId: null }
const own = { workspaceId: 'workspace-a', projectId: null }
const projectOwned = { workspaceId: 'workspace-a', projectId: 'project-a' }
const otherProject = { workspaceId: 'workspace-a', projectId: 'project-b' }
const foreign = { workspaceId: 'workspace-b', projectId: null }

const inProjectA = { workspaceId: 'workspace-a', projectId: 'project-a' }
const inNoProject = { workspaceId: 'workspace-a' }

describe('agent scope', () => {
  it('reads a null workspace and a null project as a global definition', () => {
    expect(isGlobalAgent(global)).toBe(true)
    expect(isGlobalAgent(own)).toBe(false)
    expect(isGlobalAgent(projectOwned)).toBe(false)
  })

  it('lets a workspace see its own profiles and every global one, and nothing else', () => {
    expect(agentInScope(global, inProjectA)).toBe(true)
    expect(agentInScope(own, inProjectA)).toBe(true)
    expect(agentInScope(foreign, inProjectA)).toBe(false)
  })

  it('lets a project see its own profiles, the workspace-wide ones, and the global ones — never another project’s', () => {
    expect(agentInScope(projectOwned, inProjectA)).toBe(true)
    expect(agentInScope(own, inProjectA)).toBe(true)
    expect(agentInScope(global, inProjectA)).toBe(true)
    // Same workspace, another project: the profile is that project's own and answers nothing here.
    expect(agentInScope(otherProject, inProjectA)).toBe(false)
  })

  it('answers a thread filed under no project with the workspace-wide and global profiles only', () => {
    expect(agentInScope(global, inNoProject)).toBe(true)
    expect(agentInScope(own, inNoProject)).toBe(true)
    expect(agentInScope(projectOwned, inNoProject)).toBe(false)
  })

  it('intersects a global grant with what the workspace links', () => {
    // A global profile carries grants no single workspace is guaranteed to link.
    expect(effectiveGrants(global, ['read', 'bash', 'web_fetch'], ['read', 'web_fetch'])).toEqual(['read', 'web_fetch'])
    expect(effectiveGrants(global, ['read'], [])).toEqual([])
  })

  it('leaves a workspace-owned grant alone: its workspace already bounded it when it was written', () => {
    expect(effectiveGrants(own, ['read', 'bash'], ['read'])).toEqual(['read', 'bash'])
  })
})
