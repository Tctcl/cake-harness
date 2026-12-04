import { describe, expect, it } from 'vitest'

import { conversationPath, projectPath, slugify, WORKSPACE_ROOT } from './folder.js'

describe('slugify', () => {
  it('lowercases, dashes the runs of punctuation and trims the ends', () => {
    expect(slugify('Chord Postgres')).toBe('chord-postgres')
    expect(slugify('  Cake / Harness  ')).toBe('cake-harness')
    expect(slugify('v1.4.0 notes')).toBe('v1-4-0-notes')
  })

  it('refuses a name that has nothing to build a folder from', () => {
    expect(() => slugify('***')).toThrow(/no letters or digits/)
  })

  it('keeps the slug a usable folder name', () => {
    expect(slugify('A'.repeat(200))).toHaveLength(60)
    expect(slugify('trailing-')).toBe('trailing')
  })
})

describe('projectPath', () => {
  it('resolves an environment-relative folder against the workspace', () => {
    expect(projectPath('chord-postgres')).toBe(`${WORKSPACE_ROOT}/chord-postgres`)
    expect(projectPath('mono/apps/api')).toBe(`${WORKSPACE_ROOT}/mono/apps/api`)
  })

  it('refuses a folder that is absolute, empty or would leave the workspace', () => {
    expect(projectPath('/etc')).toBeUndefined()
    expect(projectPath('  ')).toBeUndefined()
    expect(projectPath('../elsewhere')).toBeUndefined()
    // The workspace root itself is not a project folder: it is where a project-less conversation works.
    expect(projectPath('.')).toBeUndefined()
  })
})

describe('conversationPath', () => {
  it('appends the area path to the project folder', () => {
    expect(conversationPath('chord-postgres', 'apps/backend')).toBe(`${WORKSPACE_ROOT}/chord-postgres/apps/backend`)
    expect(conversationPath('chord-postgres', '')).toBe(`${WORKSPACE_ROOT}/chord-postgres`)
    expect(conversationPath('chord-postgres', undefined)).toBe(`${WORKSPACE_ROOT}/chord-postgres`)
  })

  it('refuses an area path that would climb out of the project', () => {
    expect(conversationPath('chord-postgres', '../sibling')).toBeUndefined()
    expect(conversationPath('chord-postgres', '/etc')).toBeUndefined()
  })
})
