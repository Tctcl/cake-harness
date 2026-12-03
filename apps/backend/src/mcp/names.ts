/**
 * The MCP naming contract, in one module because two unrelated places need it: the tool selection (which decides
 * whether an extension is filtered by a tool grant) and the MCP runtime (which builds the names).
 */

/** The extension a server's tools live in, and the prefix that keeps one out of the catalog-grant filter. */
export const MCP_EXTENSION_PREFIX = 'mcp:'

/** Every tool an MCP server offers is namespaced, so two servers may serve a tool of the same name. */
export const MCP_TOOL_PREFIX = 'mcp__'

/** Tool and extension names carry only characters every provider accepts; a server name is the user's to choose. */
const sanitise = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, '_')

export const mcpExtensionName = (serverId: string): string => `${MCP_EXTENSION_PREFIX}${serverId}`

/** `mcp__<server>__<tool>`, the name the model calls and the transcript shows. */
export const mcpToolName = (serverName: string, toolName: string): string =>
  `${MCP_TOOL_PREFIX}${sanitise(serverName)}__${sanitise(toolName)}`
