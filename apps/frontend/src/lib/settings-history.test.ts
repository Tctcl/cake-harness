import { describe, expect, it } from 'vitest'

import { oauthCallbackOf, pathOfSection, sectionOfPath } from './settings-history.ts'

describe('the address bar of a settings section', () => {
  it('names every section, and answers `/settings` with the first one', () => {
    expect(pathOfSection('account')).toBe('/settings')
    expect(pathOfSection('mcp')).toBe('/settings/mcp')
    expect(sectionOfPath('/settings/mcp')).toBe('mcp')
    expect(sectionOfPath('/settings')).toBe('account')
    expect(sectionOfPath('/settings/')).toBe('account')
  })

  it('is not a settings path when it is not one, so the chat keeps its own URLs', () => {
    expect(sectionOfPath('/')).toBeNull()
    expect(sectionOfPath('/s/token')).toBeNull()
    expect(sectionOfPath('/settings/nope')).toBeNull()
  })
})

describe('the query an MCP sign-in comes back with', () => {
  it('reads the code and the state, and ignores a query without one', () => {
    expect(oauthCallbackOf('?code=abc&state=xyz')).toEqual({ code: 'abc', state: 'xyz' })
    expect(oauthCallbackOf('?code=abc')).toEqual({ code: 'abc', state: null })
    expect(oauthCallbackOf('?state=xyz')).toBeNull()
    expect(oauthCallbackOf('?code=')).toBeNull()
    expect(oauthCallbackOf('')).toBeNull()
  })
})
