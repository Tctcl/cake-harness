import { describe, expect, it } from 'vitest'

import {
  checkedScope,
  DEFAULT_SHARE_SCOPE,
  scopeDocument,
  scopeOf,
  ShareScopeError,
} from './scope.js'

const ID = '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f'

describe('the scope a request asked for', () => {
  it('takes the narrowest reading when nothing was chosen', () => {
    expect(checkedScope(undefined)).toEqual(DEFAULT_SHARE_SCOPE)
    expect(checkedScope({})).toEqual(DEFAULT_SHARE_SCOPE)
    expect(DEFAULT_SHARE_SCOPE).toEqual({
      toolCalls: false,
      subagents: false,
      artifacts: false,
      excludedArtifactIds: [],
    })
  })

  it('keeps each choice as it was made', () => {
    expect(checkedScope({ toolCalls: true, artifacts: true })).toEqual({
      toolCalls: true,
      subagents: false,
      artifacts: true,
      excludedArtifactIds: [],
    })
  })

  it('normalises and de-duplicates the files it leaves out', () => {
    expect(checkedScope({ artifacts: true, excludedArtifactIds: [ID, ID.toUpperCase()] }))
      .toEqual({ toolCalls: false, subagents: false, artifacts: true, excludedArtifactIds: [ID] })
  })

  it('refuses a flag that is not a boolean and an id that is not an artifact id', () => {
    expect(() => checkedScope({ toolCalls: 'yes' } as never)).toThrow(ShareScopeError)
    expect(() => checkedScope({ excludedArtifactIds: ['nope'] })).toThrow(ShareScopeError)
    expect(() => checkedScope({ excludedArtifactIds: [1 as never] })).toThrow(ShareScopeError)
  })
})

describe('the scope a stored row holds', () => {
  it('reads a document it wrote back to the same value', () => {
    const scope = { toolCalls: true, subagents: false, artifacts: true, excludedArtifactIds: [ID] }

    expect(scopeOf(scopeDocument(scope))).toEqual(scope)
  })

  it('reads an empty document, a missing column and a shape it does not know as words only', () => {
    for (const value of [{}, null, undefined, 'scope', [], 42]) {
      expect(scopeOf(value)).toEqual(DEFAULT_SHARE_SCOPE)
    }
  })

  it('keeps the flags of a document that lost one field, and drops an id that is not one', () => {
    expect(scopeOf({ toolCalls: true, excludedArtifactIds: [ID, 'nope', 3] })).toEqual({
      toolCalls: true,
      subagents: false,
      artifacts: false,
      excludedArtifactIds: [ID],
    })
  })
})
