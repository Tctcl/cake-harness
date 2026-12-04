import type { FastifyInstance } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { buildServer } from '../server.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'
import { TriggerRepository } from '../triggers/repository.js'
import { TriggerService } from '../triggers/service.js'
import { signatureOf } from '../triggers/webhook.js'

const url = process.env['DATABASE_URL']
const OWNER = 'owner'
const PASSWORD = 'a-long-enough-password'
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined }

/** What the installer does before a browser can sign in: a username and a password on the seeded owner row. */
const install = async (server: FastifyInstance, auth: AuthService): Promise<string> => {
  await auth.bootstrapOwner(OWNER, PASSWORD)
  const signedIn = await server.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: OWNER, password: PASSWORD },
  })
  const cookie = String(signedIn.headers['set-cookie'] ?? '').split(';')[0]
  if (cookie === undefined || cookie === '') throw new Error(`the owner could not sign in: ${signedIn.statusCode}`)

  return cookie
}

if (url === undefined) {
  describe.skip('trigger routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const pools: ReturnType<typeof createPool>[] = []

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()))
  })

  /** One signed-in server over an empty schema, with one global agent and a trigger service that fires nothing. */
  const serve = async () => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: url, SECRET_KEY: 'a-test-secret-key' })
    const pool = createPool(url, { max: 3 })
    pools.push(pool)
    const schema = createSchema(`triggers${run}_${caseIndex++}_`)
    await migrate(pool, schema)

    const agents = new AgentRepository(pool, schema)
    const profile = await agents.createGlobal(LOCAL_USER_ID, { name: 'Builder', allowAll: true })
    const repository = new TriggerRepository(pool, schema, config.secrets)
    const triggers = new TriggerService({
      repository,
      ownerId: LOCAL_USER_ID,
      log: silent as never,
      readAgent: (id) => agents.find(id),
      toolNamesOf: async () => null,
      describePlace: async () => ({ project: '', folder: '' }),
    })
    // Firing is the service's own suite; here the runtime only has to exist so a delivery can reach the service.
    triggers.attach({
      openThread: async () => ({ id: '00000000-0000-4000-8000-000000000001' }) as never,
      submit: async () => undefined,
    })

    const auth = new AuthService({ pool, schema, secrets: config.secrets })
    // Registration reads the capability catalog; the trigger routes reach nothing else.
    const agent = { auth, triggers, capabilities: { tools: {}, skills: {}, servers: {} } } as unknown as Agent
    const server = buildServer(config, { agent })

    return { server, cookie: await install(server, auth), agentId: profile.id }
  }

  const body = (agentId: string) => ({
    name: 'Nightly upstream check',
    kind: 'schedule',
    config: { cron: '0 3 * * *', tz: 'Europe/Berlin' },
    messageTemplate: 'Check {{repo}} for new releases',
    agentId,
    enabled: true,
  })

  describe('trigger routes', () => {
    it('creates a schedule, lists it, edits it and takes it out of the list again', async () => {
      const { server, cookie, agentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/triggers',
          headers: { cookie },
          payload: body(agentId),
        })
        expect(created.statusCode).toBe(201)
        const trigger = created.json<{ id: string; kind: string; enabled: boolean; nextDueAt: string | null }>()
        expect(trigger.kind).toBe('schedule')
        expect(trigger.enabled).toBe(true)
        expect(trigger.nextDueAt).not.toBeNull()

        const listed = await server.inject({ method: 'GET', url: '/triggers', headers: { cookie } })
        expect(listed.json<{ triggers: { id: string }[] }>().triggers.map((entry) => entry.id)).toEqual([trigger.id])

        const patched = await server.inject({
          method: 'PATCH',
          url: `/triggers/${trigger.id}`,
          headers: { cookie },
          payload: { ...body(agentId), enabled: false, name: 'Nightly upstream check, off' },
        })
        expect(patched.statusCode).toBe(200)
        expect(patched.json<{ enabled: boolean; nextDueAt: string | null }>()).toMatchObject({
          enabled: false,
          nextDueAt: null,
        })

        const removed = await server.inject({ method: 'DELETE', url: `/triggers/${trigger.id}`, headers: { cookie } })
        expect(removed.statusCode).toBe(204)
        expect((await server.inject({ method: 'GET', url: '/triggers', headers: { cookie } })).json()).toEqual({
          triggers: [],
        })
      } finally {
        await server.close()
      }
    })

    it('refuses a schedule with no cron, and a trigger whose agent does not exist', async () => {
      const { server, cookie, agentId } = await serve()
      try {
        const noCron = await server.inject({
          method: 'POST',
          url: '/triggers',
          headers: { cookie },
          payload: { ...body(agentId), config: {} },
        })
        expect(noCron.statusCode).toBe(400)

        const noAgent = await server.inject({
          method: 'POST',
          url: '/triggers',
          headers: { cookie },
          payload: body('00000000-0000-4000-8000-0000000000aa'),
        })
        expect(noAgent.statusCode).toBe(400)
        expect(noAgent.json<{ error: { code: string } }>().error.code).toBe('TRIGGER_AGENT_INVALID')
      } finally {
        await server.close()
      }
    })

    it('hands out a webhook secret once, and never reads it back', async () => {
      const { server, cookie, agentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/triggers',
          headers: { cookie },
          payload: { ...body(agentId), kind: 'webhook', config: {} },
        })
        const trigger = created.json<{ id: string; secret?: string; hasSecret: boolean }>()
        expect(typeof trigger.secret).toBe('string')
        expect(trigger.hasSecret).toBe(true)

        const listed = await server.inject({ method: 'GET', url: '/triggers', headers: { cookie } })
        expect((listed.json<{ triggers: { secret?: string }[] }>().triggers[0] as { secret?: string }).secret)
          .toBeUndefined()

        const rotated = await server.inject({
          method: 'PATCH',
          url: `/triggers/${trigger.id}`,
          headers: { cookie },
          payload: { ...body(agentId), kind: 'webhook', config: {}, rotateSecret: true },
        })
        expect(rotated.json<{ secret?: string }>().secret).not.toBe(trigger.secret)
      } finally {
        await server.close()
      }
    })

    it('shows the run history of a trigger, newest first', async () => {
      const { server, cookie, agentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/triggers',
          headers: { cookie },
          payload: { ...body(agentId), kind: 'webhook', config: {} },
        })
        const trigger = created.json<{ id: string; secret: string }>()
        const delivery = JSON.stringify({ action: 'published', release: { tag_name: 'v1.0.0' } })
        const delivered = await server.inject({
          method: 'POST',
          url: `/webhooks/triggers/${trigger.id}`,
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': signatureOf(trigger.secret, delivery),
            'x-github-event': 'release',
            'x-github-delivery': 'delivery-1',
          },
          payload: delivery,
        })
        expect(delivered.statusCode).toBe(202)

        const runs = await server.inject({ method: 'GET', url: `/triggers/${trigger.id}/runs`, headers: { cookie } })
        expect(runs.statusCode).toBe(200)
        expect(runs.json<{ runs: { status: string; message: string }[] }>()).toMatchObject({
          runs: [{ status: 'ok', message: 'Check  for new releases' }],
        })
      } finally {
        await server.close()
      }
    })

    it('refuses a delivery with a bad signature without saying whether the trigger exists', async () => {
      const { server, cookie, agentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/triggers',
          headers: { cookie },
          payload: { ...body(agentId), kind: 'webhook', config: {} },
        })
        const trigger = created.json<{ id: string }>()
        const refused = await server.inject({
          method: 'POST',
          url: `/webhooks/triggers/${trigger.id}`,
          headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' },
          payload: '{}',
        })
        expect(refused.statusCode).toBe(429)
        expect(refused.body).not.toContain(trigger.id)

        const unknown = await server.inject({
          method: 'POST',
          url: '/webhooks/triggers/00000000-0000-4000-8000-0000000000ab',
          headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' },
          payload: '{}',
        })
        expect(unknown.statusCode).toBe(404)
      } finally {
        await server.close()
      }
    })

    it('keeps the list behind the session', async () => {
      const { server } = await serve()
      try {
        expect((await server.inject({ method: 'GET', url: '/triggers' })).statusCode).toBe(401)
      } finally {
        await server.close()
      }
    })
  })
}
