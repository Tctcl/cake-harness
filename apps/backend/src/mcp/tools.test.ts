import { describe, expect, it } from 'vitest'

import type { McpSession } from './client.js'
import { mcpExtensionName, mcpToolName } from './names.js'
import { mcpToolRegistrations } from './tools.js'

const SERVER = { id: '6c1a0f7e-0a1b-4c2d-8e3f-0a1b2c3d4e5f', name: 'github' }

const tools = [
  { name: 'search_issues', description: 'Search  issues.\nBy query.', parameters: { type: 'object' } },
  { name: 'get/issue', description: '', parameters: { type: 'object' } },
  { name: 'search_issues', description: 'A duplicate name.', parameters: { type: 'object' } },
]

const sessionOf = (overrides: Partial<McpSession> = {}): McpSession => {
  const session = {
    callTool: async () => ({ text: 'done', isError: false }),
    ...overrides,
  }

  return session as unknown as McpSession
}

describe('MCP tool names', () => {
  it('namespaces a tool by its server, with one spelling every provider accepts', () => {
    expect(mcpToolName('github', 'search_issues')).toBe('mcp__github__search_issues')
    expect(mcpToolName('my server', 'a/b c')).toBe('mcp__my_server__a_b_c')
    expect(mcpExtensionName(SERVER.id)).toBe(`mcp:${SERVER.id}`)
  })
})

describe('the tools one server advertises', () => {
  it('offers each name once, described by the server it belongs to', () => {
    const registrations = mcpToolRegistrations(SERVER, tools, {
      serverName: SERVER.name,
      session: async () => sessionOf(),
    })

    expect(registrations.map((tool) => tool.name)).toEqual([
      'mcp__github__search_issues',
      'mcp__github__get_issue',
    ])
    expect(registrations[0]?.description).toBe('Search issues. By query. (MCP server "github")')
    expect(registrations[1]?.description).toBe('A tool of the MCP server "github".')
    // The server's schema travels unchanged: the harness validates against it, so a copy here could only drift.
    expect(registrations[0]?.parameters).toEqual({ type: 'object' })
    // A call reaches a real service, so a rerun after a restart could repeat it.
    expect(registrations[0]?.replay).toBe('unsafe')
  })

  it('hands the call to the session and returns what it said', async () => {
    const calls: { name: string; args: Record<string, unknown> }[] = []
    const [tool] = mcpToolRegistrations(SERVER, tools, {
      serverName: SERVER.name,
      session: async () => sessionOf({
        callTool: async (name, args) => {
          calls.push({ name, args })

          return { text: 'three issues', isError: false }
        },
      }),
    })

    const result = await tool?.execute({ query: 'open' }, {} as never, {} as never)

    expect(calls).toEqual([{ name: 'search_issues', args: { query: 'open' } }])
    expect(result).toEqual({ output: [{ type: 'text', text: 'three issues' }] })
  })

  it('keeps a tool that reported an error an error result', async () => {
    const [tool] = mcpToolRegistrations(SERVER, tools, {
      serverName: SERVER.name,
      session: async () => sessionOf({ callTool: async () => ({ text: 'not found', isError: true }) }),
    })

    await expect(tool?.execute({}, {} as never, {} as never)).resolves.toEqual({
      output: [{ type: 'text', text: 'not found' }],
      isError: true,
    })
  })

  it('says the server is down rather than that the tool does not exist', async () => {
    const [tool] = mcpToolRegistrations(SERVER, tools, {
      serverName: SERVER.name,
      session: async () => {
        throw new Error('connect ECONNREFUSED')
      },
    })

    await expect(tool?.execute({}, {} as never, {} as never)).resolves.toEqual({
      output: [{ type: 'text', text: 'the MCP server "github" is not reachable: connect ECONNREFUSED' }],
      isError: true,
    })
  })

  it('names the tool when the call itself fails', async () => {
    const [tool] = mcpToolRegistrations(SERVER, tools, {
      serverName: SERVER.name,
      session: async () => sessionOf({
        callTool: async () => {
          throw new Error('the MCP server exited with code 1')
        },
      }),
    })

    const result = await tool?.execute({}, {} as never, {} as never)

    expect(result).toEqual({
      output: [{
        type: 'text',
        text: 'mcp__github__search_issues failed: the MCP server exited with code 1',
      }],
      isError: true,
    })
  })
})
