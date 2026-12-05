import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import { Harness, MemoryStorage, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { silentLogger } from '../logger.js'
import { withTestDatabase } from '../test/postgres/database.js'
import { createHarnessTelemetry } from './emitter.js'
import { argsHash } from './redact.js'
import { withToolCall } from './tool-call.js'

/**
 * `tool.call`, on a real tool call: the wrapper sits where the registry puts it — around execution — and a faux model
 * makes two calls, one that answers and one that rejects. The row says what the call was, never what it was given.
 *
 * `DATABASE_URL` must point at a disposable database whose user may create databases; without it this file reports
 * nothing.
 */
const url = process.env['DATABASE_URL']

/** The argument the row must not contain: a secret in a tool's arguments is the reason the hash exists. */
const SECRET = 'sk-live-this-value-must-never-be-stored-7f3a'

interface Row {
  readonly kind: string
  readonly tool: string | null
  readonly outcome: string | null
  readonly duration_ms: number | null
  readonly bytes_in: number | null
  readonly bytes_out: number | null
  readonly payload: Record<string, unknown>
}

if (url === undefined) {
  describe.skip('tool.call (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  describe('tool.call', () => {
    it('reports each call once, with its digest and answer, and stores no argument value', async () => {
      await withTestDatabase(async (opened) => {
        const telemetry = createHarnessTelemetry({
          store: opened.database.pool,
          schema: opened.database.schema,
          log: silentLogger,
          flushMs: 3_600_000,
        })
        const echo = defineTool({
          name: 'echo',
          description: 'Echo the text back.',
          parameters: {
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
            additionalProperties: false,
          },
          async execute(args) {
            const input = args as { text: string }

            return { output: [{ type: 'text' as const, text: `echoed ${input.text}` }] }
          },
        })
        const boom = defineTool({
          name: 'boom',
          description: 'Refuse the call.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          async execute() {
            throw new Error('the tool refused')
          },
        })
        const registry = createRegistry()
        registry.install(defineExtension({
          name: 'probe',
          tools: [
            withToolCall(echo as ToolRegistration, { telemetry }),
            withToolCall(boom as ToolRegistration, { telemetry }),
          ],
        }))
        const faux = fauxProvider({ provider: 'faux', models: [{ id: 'cake' }] })
        const models = createModels()
        models.setProvider(faux.provider)
        const memory = new MemoryStorage()
        const harness = await Harness.open(memory, { models, registry }, CONTEXT)
        try {
          const conversation = await harness.createConversation(
            {
              ownership: { kind: 'ownerless' },
              agent: {
                model: { provider: 'faux', modelId: 'cake' },
                thinkingLevel: 'low',
                tools: registry.snapshot().tools().map((entry) => entry.tool),
              },
            },
            CONTEXT,
          )
          faux.setResponses([
            () => fauxAssistantMessage(
              [fauxToolCall('echo', { text: SECRET }, { id: 'call-1' })],
              { stopReason: 'toolUse' },
            ),
            () => fauxAssistantMessage(
              [fauxToolCall('boom', {}, { id: 'call-2' })],
              { stopReason: 'toolUse' },
            ),
            () => fauxAssistantMessage('done'),
          ])
          const submission = await conversation.submit({ type: 'input', content: 'try both' }, CONTEXT)
          await submission.wait(CONTEXT)
          await telemetry.flush()

          const rows = (await opened.database.pool.query<Row>(
            `SELECT kind, tool, outcome, duration_ms, bytes_in, bytes_out, payload
               FROM ${opened.database.schema.tables.harnessEvents} ORDER BY id`,
          )).rows
          expect(rows.map((row) => [row.kind, row.tool, row.outcome])).toEqual([
            ['tool.call', 'echo', 'ok'],
            // The wrapper reports the rejection and re-throws it: the turn still saw the failure the tool raised.
            ['tool.call', 'boom', 'threw'],
          ])

          const answered = rows[0]
          expect(answered?.payload).toMatchObject({
            argsHash: argsHash({ text: SECRET }),
            errorClass: 'none',
            ok: true,
            truncated: false,
          })
          expect(answered?.bytes_in).toBeGreaterThan(0)
          expect(answered?.bytes_out).toBeGreaterThan(0)
          expect(answered?.duration_ms).toBeGreaterThanOrEqual(0)
          expect(rows[1]?.payload).toMatchObject({ errorClass: 'threw', ok: false })

          // The arguments are a digest and a size; the value itself is nowhere in the table.
          expect(JSON.stringify(rows)).not.toContain(SECRET)
          expect(JSON.stringify(rows)).not.toContain('echoed')
        } finally {
          await telemetry.close()
          await harness.close(CONTEXT)
          await memory.close(CONTEXT)
        }
      })
    }, 30_000)
  })
}
