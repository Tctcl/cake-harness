import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { Extension } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { reminderTools, withCapabilityExtensions } from './capability-extensions.js'

const tool = (name: string) => defineTool({
  name,
  description: name,
  parameters: { type: 'object' },
  async execute() {
    return { output: [{ type: 'text' as const, text: name }] }
  },
})

const selection = (extensions: readonly Extension[] = []) => ({
  extensions,
  tools: extensions.flatMap((extension) => extension.tools ?? []),
})

describe('withCapabilityExtensions', () => {
  it('leaves the selection untouched when a turn brought nothing with it', () => {
    const base = selection([defineExtension({ name: 'cake' })])

    expect(withCapabilityExtensions(base, [undefined, undefined])).toBe(base)
  })

  it('appends the extensions and the tools they bring, after the ones the registry selected', () => {
    const base = selection([defineExtension({ name: 'cake', tools: [tool('read')] })])
    const skills = defineExtension({ name: 'skills', tools: [tool('skill')] })
    const mcp = defineExtension({ name: 'mcp:server', tools: [tool('mcp__github__search')] })
    const merged = withCapabilityExtensions(base, [skills, undefined, mcp])

    expect(merged.extensions.map((extension) => extension.name)).toEqual(['cake', 'skills', 'mcp:server'])
    expect(merged.tools.map((entry) => entry.name)).toEqual(['read', 'skill', 'mcp__github__search'])
  })

  it('keeps a server’s tools out of the reminder, where the schemas already say what they do', () => {
    const named = reminderTools([
      { name: 'read', description: 'Read a file.' },
      { name: 'skill', description: 'Read a skill.' },
      { name: 'mcp__github__search_issues', description: 'Search issues. (MCP server "github")' },
    ])

    expect(named.map((tool) => tool.name)).toEqual(['read', 'skill'])
  })
})
