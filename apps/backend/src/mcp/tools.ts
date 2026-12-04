import { defineExtension } from '@earendil-works/pi-durable'
import type { Extension, ToolRegistration } from '@earendil-works/pi-durable'

import { MAX_RESULT_BYTES } from './client.js'
import type { McpCallResult, McpSession, McpToolInfo } from './client.js'
import { mcpExtensionName, mcpToolName } from './names.js'

/** How much of a server's own description of a tool reaches the model's tool list. */
const DESCRIPTION_LIMIT = 1024

/**
 * What one call does, and what it says when it cannot. A dead session is reported as the server being unreachable rather
 * than as the tool failing, because that is the difference between "this server has no such thing" and "start it".
 */
export interface McpCaller {
  /** The session open for the server; it may throw while opening, which is why this is a function. */
  session(): Promise<McpSession>
  /** The server's name, for the message a caller reads. */
  readonly serverName: string
}

const failed = (serverName: string, reason: string): McpCallResult => ({
  text: `the MCP server "${serverName}" is not reachable: ${reason}`,
  isError: true,
})

const describe = (serverName: string, description: string): string => {
  const trimmed = description.replace(/\s+/g, ' ').trim()
  if (trimmed === '') return `A tool of the MCP server "${serverName}".`
  const clipped = trimmed.length > DESCRIPTION_LIMIT ? `${trimmed.slice(0, DESCRIPTION_LIMIT - 1)}…` : trimmed

  return `${clipped} (MCP server "${serverName}")`
}

/**
 * One tool per tool a server advertised, all in the server's own extension so a grant of the server is a grant of all of
 * them. The arguments are the server's schema unchanged: validating them here as well as in the harness would be a second
 * rule set that drifts from the first.
 */
export const mcpToolRegistrations = (
  server: { readonly id: string; readonly name: string },
  tools: readonly McpToolInfo[],
  caller: McpCaller,
): ToolRegistration[] => {
  const taken = new Set<string>()
  const registrations: ToolRegistration[] = []
  for (const tool of tools) {
    const name = mcpToolName(server.name, tool.name)
    // Two advertised names may sanitise to the same one; the first wins and the rest are not offered twice.
    if (taken.has(name)) continue
    taken.add(name)
    registrations.push({
      name,
      description: describe(server.name, tool.description),
      parameters: tool.parameters,
      // A tool call is a side effect on a real service; a rerun after a restart could repeat it.
      replay: 'unsafe',
      outputLimits: { maxBytes: MAX_RESULT_BYTES, retain: 'head' },
      async execute(args) {
        let session: McpSession
        try {
          session = await caller.session()
        } catch (error) {
          const result = failed(server.name, error instanceof Error ? error.message : String(error))

          return { output: [{ type: 'text' as const, text: result.text }], isError: true }
        }

        try {
          const result = await session.callTool(tool.name, isArguments(args))
          return {
            output: [{ type: 'text' as const, text: result.text }],
            ...(result.isError ? { isError: true } : {}),
          }
        } catch (error) {
          const text = `mcp__${server.name}__${tool.name} failed: ${error instanceof Error ? error.message : String(error)}`

          return { output: [{ type: 'text' as const, text }], isError: true }
        }
      },
    })
  }

  return registrations
}

/** The harness validated `args` against the server's schema already; `tools/call` wants a JSON object. */
const isArguments = (args: unknown): Record<string, unknown> =>
  typeof args === 'object' && args !== null && !Array.isArray(args) ? { ...args } : {}

/** Installed under `mcp:<serverId>` so a conversation selects the server's tools by the server it was granted. */
export const createMcpExtension = (
  server: { readonly id: string; readonly name: string },
  tools: readonly McpToolInfo[],
  caller: McpCaller,
): Extension => defineExtension({
  name: mcpExtensionName(server.id),
  tools: mcpToolRegistrations(server, tools, caller),
})
