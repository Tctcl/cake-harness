import { defineExtension, defineTool } from '@earendil-works/pi-durable'

import { calledByTool, startJob } from '../jobs/start-job.js'
import { jobLabel } from '../jobs/job-work.js'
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

/**
 * The answer for a program that called the tool (a code mode script): it reads this result and goes on, so it gets the
 * work's output rather than a job id.
 */
const runInline = async (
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
  description: 'Search workspace files for matching lines with ripgrep or grep. Runs in the background: the call returns'
    + ' at once and the matches arrive as a message, so keep working meanwhile.',
  parameters: grepParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
    const input = args as GrepInput
    if (!(await calledByTool(api, context))) {
      return await startJob(api, context, {
        tool: 'grep',
        label: jobLabel('grep', `${input.pattern} in ${input.path ?? '.'}`),
        args: input,
      })
    }

    return await runInline('grep', api.env, (env) => grepInWorkspace(input, env, context))
  },
})

export const findTool = defineTool({
  name: 'find',
  description: 'Find workspace files and directories by name, type, and depth. Runs in the background: the call returns'
    + ' at once and the paths arrive as a message, so keep working meanwhile.',
  parameters: findParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    const input = args as FindInput
    if (!(await calledByTool(api, context))) {
      return await startJob(api, context, {
        tool: 'find',
        label: jobLabel('find', `${input.name ?? '*'} in ${input.path ?? '.'}`),
        args: input,
      })
    }

    return await runInline('find', api.env, (env) => findInWorkspace(input, env, context))
  },
})

export const lsTool = defineTool({
  name: 'ls',
  description: 'List workspace directory entries with their type and size. Runs in the background: the call returns at'
    + ' once and the listing arrives as a message, so keep working meanwhile.',
  parameters: lsParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    const input = args as LsInput
    if (!(await calledByTool(api, context))) {
      return await startJob(api, context, {
        tool: 'ls',
        label: jobLabel('ls', input.path ?? '.'),
        args: input,
      })
    }

    return await runInline('ls', api.env, (env) => listWorkspaceDirectory(input, env, context))
  },
})

export const gitTool = defineTool({
  name: 'git',
  description: 'Read repository status, history, diffs, file history, branches, and remotes. Runs in the background: the'
    + ' call returns at once and the output arrives as a message, so keep working meanwhile.',
  parameters: gitParameters,
  replay: 'safe',
  outputLimits: { maxBytes: OUTPUT_LIMIT_BYTES + 128, retain: 'head' },
  async execute(args, api, context) {
    const input = args as GitInput
    if (!(await calledByTool(api, context))) {
      return await startJob(api, context, {
        tool: 'git',
        label: jobLabel('git', [input.subcommand, ...(input.args ?? [])].join(' ')),
        args: input,
      })
    }

    return await runInline('git', api.env, (env) => gitInWorkspace(input, env, context))
  },
})

/** The read-only workspace inspection tools use the environment but never write to it. */
export const createReadonlyToolsExtension = () =>
  defineExtension({ name: 'readonly-tools', tools: [grepTool, findTool, lsTool, gitTool] })
