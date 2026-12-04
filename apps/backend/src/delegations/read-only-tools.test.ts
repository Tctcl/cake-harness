import type { ToolRegistration } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { SNAPSHOTS_VERIFY_EXTENSION } from '../capabilities/snapshots.js'
import { READ_ONLY_TOOLS, readOnlySelection } from './read-only-tools.js'

const tool = (name: string): ToolRegistration => ({
  name,
  description: `${name} for a test`,
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  replay: 'safe',
  execute: async () => ({ output: [] }),
})

const selectionOf = (...names: readonly string[]) => ({
  extensions: [],
  tools: names.map((name) => tool(name)),
})

describe('the tools a verify delegation keeps', () => {
  it('keeps both web tools: a verification reads the web and changes nothing by doing it', () => {
    expect(READ_ONLY_TOOLS.has('web_fetch')).toBe(true)
    expect(READ_ONLY_TOOLS.has('web_search')).toBe(true)
    expect(readOnlySelection(selectionOf('read', 'web_fetch', 'web_search')).tools.map(({ name }) => name))
      .toEqual(['read', 'web_fetch', 'web_search'])
  })

  it('loses every tool that writes, runs, or that nobody has classified', () => {
    const selection = readOnlySelection(selectionOf(
      'read',
      'write',
      'edit',
      'bash',
      'state',
      'todo_update',
      'todo_complete',
      'render',
      'codemode',
      'delegate',
      'ask_user',
    ))

    expect(selection.tools.map(({ name }) => name)).toEqual(['read'])
    // An unclassified tool is dropped too, which is what makes the list an allowlist rather than a denylist.
    expect(READ_ONLY_TOOLS.has('render')).toBe(false)
    expect(READ_ONLY_TOOLS.has('tool_nobody_wrote_yet')).toBe(false)
  })

  it('adds the snapshots wrapper that refuses a restore', () => {
    const selection = readOnlySelection(selectionOf('snapshots'))

    expect(selection.tools.map(({ name }) => name)).toEqual(['snapshots'])
    expect(selection.extensions.map(({ name }) => name)).toEqual([SNAPSHOTS_VERIFY_EXTENSION])
  })
})
