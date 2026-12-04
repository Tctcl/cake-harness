import { describe, expect, it } from 'vitest'

import { agentInScope, effectiveGrants, isGlobalAgent } from './agent-scope.js'

const global = { workspaceId: null }
const own = { workspaceId: 'workspace-a' }
const foreign = { workspaceId: 'workspace-b' }

describe('agent scope', () => {
  it('reads a null workspace as a global definition', () => {
    expect(isGlobalAgent(global)).toBe(true)
    expect(isGlobalAgent(own)).toBe(false)
  })

  it('lets a workspace see its own profiles and every global one, and nothing else', () => {
    expect(agentInScope(global, 'workspace-a')).toBe(true)
    expect(agentInScope(own, 'workspace-a')).toBe(true)
    expect(agentInScope(foreign, 'workspace-a')).toBe(false)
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
