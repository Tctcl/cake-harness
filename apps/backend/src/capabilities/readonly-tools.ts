import { defineExtension, defineTool } from '@earendil-works/pi-durable'

import {
  findInWorkspace,
  gitInWorkspace,
  grepInWorkspace,
  listWorkspaceDirectory,
} from './workspace-work.js'
import type { FindInput, GitInput, GrepInput, LsInput, ReadonlyEnvironment } from './workspace-work.js'

const OUTPUT_LIMIT_BYTES = 50 * 1024
const MAX_RESULTS = 1000
const DEFAULT_MAX_RESULTS = 200

const failedToolResult = (name: string, error: unknown) => ({
  output: [{ type: 'text' as const, text: `${name} failed: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
})

const executeWithEnv = async (
  name: string,
  env: ReadonlyEnvironment | undefined,
  run: (env: ReadonlyEnvironment) => Promise<string>,
) => {
  if (env === undefined) return failedToolResult(name, 'This tool requires a workspace container')

  try {
    return { output: [{ type: 'text' as const, text: await run(env) }] }
  } catch (error) {
    return failedToolResult(name, error)
  }
}

const grepParameters = {
  type: 'object',
  properties: {
    pattern: { type: 'string' },
    path: { type: 'string', default: '.' },
    glob: { type: 'string' },
    ignoreCase: { type: 'boolean' },
    maxResults: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, default: DEFAULT_MAX_RESULTS },
  },
  required: ['pattern'],
  additionalProperties: false,
} as const

const findParameters = {
  type: 'object',
  properties: {
    path: { type: 'string', default: '.' },
    name: { type: 'string' },
    type: { type: 'string', enum: ['file', 'dir'] },
    maxDepth: { type: 'integer', minimum: 0 },
    maxResults: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, default: DEFAULT_MAX_RESULTS },
  },
  additionalProperties: false,
} as const

const lsParameters = {
  type: 'object',
  properties: { path: { type: 'string', default: '.' } },
  additionalProperties: false,
} as const

const gitParameters = {
  type: 'object',
  properties: {
    subcommand: { type: 'string', enum: ['status', 'log', 'diff', 'show', 'blame', 'branch', 'remote'] },
    args: { type: 'array', items: { type: 'string' } },
  },
  required: ['subcommand'],
  additionalProperties: false,
} as const

export const grepTool = defineTool({
  name: 'grep',
  description: 'Search workspace files for matching lines with ripgrep or grep.',
  parameters: grepParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
    const input = args as GrepInput

    return await executeWithEnv('grep', api.env, (env) => grepInWorkspace(input, env, context))
  },
})

export const findTool = defineTool({
  name: 'find',
  description: 'Find workspace files and directories by name, type, and depth.',
  parameters: findParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    const input = args as FindInput

    return await executeWithEnv('find', api.env, (env) => findInWorkspace(input, env, context))
  },
})

export const lsTool = defineTool({
  name: 'ls',
  description: 'List workspace directory entries with their type and size.',
  parameters: lsParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    const input = args as LsInput

    return await executeWithEnv('ls', api.env, (env) => listWorkspaceDirectory(input, env, context))
  },
})

export const gitTool = defineTool({
  name: 'git',
  description: 'Read repository status, history, diffs, file history, branches, and remotes.',
  parameters: gitParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    const input = args as GitInput

    return await executeWithEnv('git', api.env, (env) => gitInWorkspace(input, env, context))
  },
})

/** The read-only workspace inspection tools use the environment but never write to it. */
export const createReadonlyToolsExtension = () =>
  defineExtension({ name: 'readonly-tools', tools: [grepTool, findTool, lsTool, gitTool] })
