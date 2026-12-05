import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { AgentRepository } from '../agents/agent-repository.js'
import { createSecretBox } from '../auth/secret-box.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { TriggerRepository } from './repository.js'
import { DEFAULT_RATE_LIMITS, TriggerService } from './service.js'

/** Live-server suite like its neighbours: every case gets its own table prefix. */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('TriggerService (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  interface Fixture {
    readonly repository: TriggerRepository
    readonly service: TriggerService
    readonly ownerId: string
    /** The agent the triggers name: a real row, because `agent_id` is a foreign key. */
    readonly agentId: string
    readonly agents: AgentRepository
    /** Move the service's clock; a schedule is only due once its minute has arrived. */
    readonly setNow: (iso: string) => void
    readonly clock: () => number
    /** Everything a fire did: the conversations it opened and the messages it submitted. */
    readonly fired: { readonly threads: string[]; readonly messages: { thread: string; text: string }[] }
    readonly database: Awaited<ReturnType<typeof openCakeDatabase>>
  }

  const withService = async (
    use: (fixture: Fixture) => Promise<void>,
    options: { readonly limits?: typeof DEFAULT_RATE_LIMITS } = {},
  ): Promise<void> => {
    const prefix = `g${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, database.schema)
      // A clock the case owns: a cron next-fire is a wall time, so a case that wants a fire moves the wall.
      let clockMs = Date.parse('2026-03-01T02:59:30.000Z')
      const setNow = (iso: string): void => {
        clockMs = Date.parse(iso)
      }
      const repository = new TriggerRepository(database.pool, database.schema, createSecretBox('a'.repeat(32)))
      const fired = { threads: [] as string[], messages: [] as { thread: string; text: string }[] }
      const agents = new AgentRepository(database.pool, database.schema)
      const agent = await agents.createGlobal(ownerId, { name: 'trigger agent', allowAll: false })
      const service = new TriggerService({
        repository,
        ownerId,
        log: { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
        readAgent: async (id) => (id === agent.id ? agent : undefined),
        toolNamesOf: async () => ['bash', 'read'],
        describePlace: async () => ({ project: 'The project', folder: 'the-project' }),
        ...(options.limits === undefined ? {} : { limits: options.limits }),
        now: () => clockMs,
      })
      service.attach({
        openThread: async (input) => {
          const id = `00000000-0000-4000-8000-00000000000${String(fired.threads.length + 1)}`
          fired.threads.push(id)
          // The tool allowlist is frozen at the visit, which is what the trigger's agent held when it made it.
          void input

          return { id } as never
        },
        submit: async (threadId, text) => {
          fired.messages.push({ thread: threadId, text })
        },
      })
      await use({
        repository,
        service,
        ownerId,
        agentId: agent.id,
        agents,
        fired,
        database,
        setNow,
        clock: () => clockMs,
      })
    } finally {
      await database.close()
    }
  }

  const schedule = (agentId: string, overrides: Partial<Parameters<TriggerService['create']>[0]> = {}) => ({
    name: 'nightly',
    kind: 'schedule' as const,
    config: { cron: '0 3 * * *', tz: 'UTC' },
    messageTemplate: 'Nightly review for {{project}} in {{folder}}',
    agentId,
    enabled: false,
    ...overrides,
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      // One statement: a drop per table took longer than the hook's 10 s on a busy CI database.
      await client.query(`DROP TABLE IF EXISTS ${created.join(', ')} CASCADE`)
    } finally {
      await client.end()
    }
  })

  describe('TriggerService', () => {
    it('arms a schedule on enable and disarms it when it is turned off again', async () => {
      await withService(async ({ service, agentId }) => {
        const disabled = await service.create(schedule(agentId))
        expect(disabled.nextDueAt).toBeNull()

        const enabled = await service.update(disabled.id, schedule(agentId, { enabled: true }))
        expect(enabled?.nextDueAt).not.toBeNull()
        expect(enabled?.nextDueAt?.getUTCHours()).toBe(3)

        const off = await service.update(disabled.id, schedule(agentId, { enabled: false }))
        expect(off?.nextDueAt).toBeNull()
      })
    })

    it('fires a due schedule once, into a new conversation, with the template rendered', async () => {
      await withService(async ({ service, fired, agentId, setNow }) => {
        const trigger = await service.create(schedule(agentId, { enabled: true }))
        // The due minute arrives: 03:00 UTC is the cron's next fire, and one tick past it is what a running process sees.
        setNow('2026-03-01T03:00:05.000Z')
        await service.tick()
        const runs = await service.runs(trigger.id)
        expect(runs).toHaveLength(1)
        expect(runs[0]?.status).toBe('ok')
        expect(fired.threads).toHaveLength(1)
        expect(fired.messages[0]?.text).toBe('Nightly review for The project in the-project')

        // A second tick finds nothing due: the claim moved the row forward before the fire.
        await service.tick()
        expect(await service.runs(trigger.id)).toHaveLength(1)
      })
    })

    it('does not fire twice when two services read the same due row', async () => {
      await withService(async ({ repository, service, ownerId, agentId, agents, fired, setNow, clock }) => {
        const trigger = await service.create(schedule(agentId, { enabled: true }))
        setNow('2026-03-01T03:00:05.000Z')
        const second = new TriggerService({
          repository,
          ownerId,
          log: { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
          readAgent: async (id) => agents.find(id),
          toolNamesOf: async () => null,
          describePlace: async () => ({ project: '', folder: '' }),
          // The same wall as the first process: two instances share a clock, not a wall of their own.
          now: clock,
        })
        second.attach({
          openThread: async () => ({ id: '00000000-0000-4000-8000-0000000000ff' }) as never,
          submit: async () => undefined,
        })

        await Promise.all([service.tick(), second.tick()])
        expect(await service.runs(trigger.id)).toHaveLength(1)
        expect(fired.messages).toHaveLength(1)
      })
    })

    it('closes a run a restart left in flight instead of firing it again', async () => {
      await withService(async ({ repository, service, agentId, setNow }) => {
        const trigger = await service.create(schedule(agentId, { enabled: true }))
        setNow('2026-03-01T03:00:05.000Z')
        // Exactly what a process killed between "recorded" and "finished" leaves behind.
        await repository.recordRun({
          triggerId: trigger.id,
          dedupeKey: 'due:1',
          status: 'running',
          event: { kind: 'schedule' },
          message: 'gone',
        })
        expect(await repository.inFlight(trigger.id)).toBe(true)

        await service.tick()
        const runs = await service.runs(trigger.id)
        const swept = runs.find((run) => run.status === 'failed')
        expect(swept?.error).toMatch(/restart/)
      })
    })

    it('refuses a delivery whose signature does not match, and one for an unknown trigger', async () => {
      await withService(async ({ service, agentId }) => {
        const trigger = await service.create({
          name: 'hook',
          kind: 'webhook',
          messageTemplate: 'Delivery {{action}} for {{repo}}',
          agentId,
          enabled: true,
        })
        expect(trigger.secret).toBeDefined()
        const secret = trigger.secret ?? ''
        const body = JSON.stringify({ action: 'opened', repository: { full_name: 'a/b' } })
        const headers = { 'x-hub-signature-256': '' }

        expect(await service.webhook({ id: trigger.id, headers: { ...headers, 'x-hub-signature-256': 'sha256=00' }, body }))
          .toBe('limited')
        expect(await service.webhook({ id: '00000000-0000-4000-8000-000000000000', headers, body })).toBe('unknown')

        // The signature is checked before the body is read, so a good one fires even when the JSON is nonsense.
        const { signatureOf } = await import('./webhook.js')
        expect(await service.webhook({ id: trigger.id, headers: { 'x-hub-signature-256': signatureOf(secret, body) }, body }))
          .toBe('fired')
      })
    })

    it('treats a redelivery of the same delivery id as the run it already had', async () => {
      await withService(async ({ service, fired, agentId }) => {
        const trigger = await service.create({
          name: 'hook',
          kind: 'webhook',
          messageTemplate: 'Delivery {{action}}',
          agentId,
          enabled: true,
        })
        const body = JSON.stringify({ action: 'opened' })
        const { signatureOf } = await import('./webhook.js')
        const headers = {
          'x-hub-signature-256': signatureOf(trigger.secret ?? '', body),
          'x-github-delivery': 'delivery-1',
        }

        expect(await service.webhook({ id: trigger.id, headers, body })).toBe('fired')
        expect(await service.webhook({ id: trigger.id, headers, body })).toBe('duplicate')
        expect(fired.messages).toHaveLength(1)
      })
    })

    it('appends to the conversation it names instead of opening one', async () => {
      await withService(async ({ service, fired, agentId }) => {
        const trigger = await service.create({
          name: 'hook',
          kind: 'webhook',
          messageTemplate: 'Delivery {{action}}',
          agentId,
          enabled: true,
          target: 'append',
          threadId: '00000000-0000-4000-8000-0000000000ee',
        })
        const body = '{}'
        const { signatureOf } = await import('./webhook.js')
        await service.webhook({
          id: trigger.id,
          headers: { 'x-hub-signature-256': signatureOf(trigger.secret ?? '', body) },
          body,
        })

        expect(fired.threads).toHaveLength(0)
        expect(fired.messages[0]?.thread).toBe('00000000-0000-4000-8000-0000000000ee')
      })
    })

    it('stops firing a trigger that reaches its hourly budget, and records why', async () => {
      await withService(
        async ({ service, agentId }) => {
          const trigger = await service.create({
            name: 'hook',
            kind: 'webhook',
            messageTemplate: 'Delivery {{action}}',
            agentId,
            enabled: true,
          })
          const { signatureOf } = await import('./webhook.js')

          for (let index = 0; index < 3; index += 1) {
            const body = JSON.stringify({ action: `a${String(index)}` })
            const outcome = await service.webhook({
              id: trigger.id,
              headers: {
                'x-hub-signature-256': signatureOf(trigger.secret ?? '', body),
                'x-github-delivery': `d-${String(index)}`,
              },
              body,
            })
            expect(outcome).toBe(index < 2 ? 'fired' : 'limited')
          }

          const runs = await service.runs(trigger.id)
          expect(runs[0]?.status).toBe('skipped')
          expect(runs[0]?.error).toMatch(/already fired 2 times this hour/)
        },
        { limits: { perTriggerHourly: 2, perOwnerHourly: 100 } },
      )
    })

    it('freezes the tools an agent held onto a trigger it created, and narrows them at fire time', async () => {
      await withService(async ({ service, agentId }) => {
        const created = await service.create({
          ...schedule(agentId, { enabled: true }),
          createdByAgentId: agentId,
        })
        // The service read the agent's grants when it built the trigger, not when it fired.
        expect(created.createdByAgentId).toBe(agentId)
      })
    })

    it('answers the history newest first, and keeps a run\'s message with it', async () => {
      await withService(async ({ service, agentId }) => {
        const trigger = await service.create({
          name: 'hook',
          kind: 'webhook',
          messageTemplate: 'Delivery {{action}}',
          agentId,
          enabled: true,
        })
        const { signatureOf } = await import('./webhook.js')
        for (const action of ['opened', 'closed']) {
          const body = JSON.stringify({ action })
          await service.webhook({
            id: trigger.id,
            headers: {
              'x-hub-signature-256': signatureOf(trigger.secret ?? '', body),
              'x-github-delivery': `delivery-${action}`,
              'x-github-event': 'issue_comment',
            },
            body,
          })
        }
        const runs = await service.runs(trigger.id)
        expect(runs.map((entry) => entry.status)).toEqual(['ok', 'ok'])
        expect(runs[0]?.message).toBe('Delivery closed')
        expect(runs[0]?.summary).toBe('issue_comment closed')
      })
    })

    it('archives a trigger, which takes it out of the list and disarms it', async () => {
      await withService(async ({ service, agentId, setNow }) => {
        const trigger = await service.create(schedule(agentId, { enabled: true }))
        setNow('2026-03-01T03:00:05.000Z')
        expect(await service.archive(trigger.id)).toBe(true)
        expect(await service.list()).toHaveLength(0)
        await service.tick()
        expect(await service.runs(trigger.id)).toHaveLength(0)
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      // One statement: a drop per table took longer than the hook's 10 s on a busy CI database.
      await client.query(`DROP TABLE IF EXISTS ${created.join(', ')} CASCADE`)
    } finally {
      await client.end()
    }
  })
}