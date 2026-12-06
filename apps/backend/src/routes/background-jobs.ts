import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { BACKGROUND_JOB_RUNS_LIMIT } from '../background/run-log.js'

const runSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    kind: { type: 'string', enum: ['title'] },
    threadId: { type: ['string', 'null'] },
    // The conversation's name for the link; null when the thread is gone and the run outlived it.
    threadTitle: { type: ['string', 'null'] },
    modelId: { type: ['string', 'null'] },
    startedAt: { type: 'string', format: 'date-time' },
    finishedAt: { type: 'string', format: 'date-time' },
    outcome: { type: 'string', enum: ['succeeded', 'failed', 'skipped'] },
    // The redacted failure or the reason it was skipped: never a prompt, never a transcript.
    detail: { type: 'string' },
  },
  required: ['id', 'kind', 'threadId', 'threadTitle', 'modelId', 'startedAt', 'finishedAt', 'outcome', 'detail'],
  additionalProperties: false,
} as const

const listSchema = {
  type: 'object',
  properties: { runs: { type: 'array', items: runSchema } },
  required: ['runs'],
  additionalProperties: false,
} as const

const listQuery = {
  type: 'object',
  properties: { limit: { type: 'integer', minimum: 1, maximum: BACKGROUND_JOB_RUNS_LIMIT } },
  additionalProperties: false,
} as const

/**
 * What the install did on its own, newest first.
 *
 * Read-only: a run is written by the wrapper that owns the job (`background/run-log.ts`), never by a request. The session
 * hook is what makes this authenticated, like every other route here.
 */
export const backgroundJobRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const { backgroundJobs } = options.agent

  server.get<{ Querystring: { limit?: number } }>(
    '/background-jobs',
    { schema: { querystring: listQuery, response: { 200: listSchema } } },
    async (request) => ({ runs: await backgroundJobs.list(request.query.limit) }),
  )
}
