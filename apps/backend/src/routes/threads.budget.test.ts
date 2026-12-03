import fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { describe, expect, it } from 'vitest'

import type { Agent, SubmitOptions } from '../agent.js'
import { registerErrorHandling } from '../error-handler.js'
import { AppError } from '../errors.js'
import { threadRoutes } from './threads.js'

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'

/**
 * Only the submit route is under test: the budget decision itself lives in the agent, so the stub stands in for one that
 * has decided to refuse, and what this suite checks is what the HTTP surface carries and what it passes through.
 */
const serve = async (submit: Agent['submit']): Promise<FastifyInstance> => {
  const server = fastify()
  // The shipped handler maps an `AppError` to the `{ error: { code, message } }` body a client already reads.
  registerErrorHandling(server, { exposeDetails: false, sendIndex: undefined })
  await server.register(threadRoutes, { agent: { submit } as unknown as Agent })
  await server.ready()

  return server
}

const refusal = (): AppError =>
  new AppError('this workspace has used its monthly budget ($12.40 of $10.00).', {
    statusCode: 409,
    code: 'BUDGET_EXCEEDED',
  })

describe('POST /threads/:threadId/messages and the budget', () => {
  it('answers a refused turn with the stable code the chat banner reads', async () => {
    const server = await serve(async () => {
      throw refusal()
    })

    try {
      const response = await server.inject({
        method: 'POST',
        url: `/threads/${THREAD_ID}/messages`,
        payload: { message: 'hello' },
      })

      expect(response.statusCode).toBe(409)
      expect(response.json()).toEqual({
        error: { code: 'BUDGET_EXCEEDED', message: expect.stringContaining('monthly budget') },
      })
    } finally {
      await server.close()
    }
  })

  it('passes an override through so the one turn the banner offers is admitted', async () => {
    const seen: (SubmitOptions | undefined)[] = []
    const server = await serve(async (_threadId, _input, options) => {
      seen.push(options)
      if (options?.budgetOverride !== true) throw refusal()

      return 'sub_1'
    })

    try {
      const refused = await server.inject({
        method: 'POST',
        url: `/threads/${THREAD_ID}/messages`,
        payload: { message: 'hello' },
      })
      expect(refused.statusCode).toBe(409)

      const admitted = await server.inject({
        method: 'POST',
        url: `/threads/${THREAD_ID}/messages`,
        payload: { message: 'hello', budgetOverride: true },
      })
      expect(admitted.statusCode).toBe(202)
      expect(admitted.json()).toEqual({ submissionId: 'sub_1' })
      expect(seen).toEqual([{ budgetOverride: false }, { budgetOverride: true }])
    } finally {
      await server.close()
    }
  })
})
