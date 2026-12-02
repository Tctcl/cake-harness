import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import { Harness, MemoryStorage, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { boundResult, collapseRepeats, createResultLimitsExtension, elideMiddle } from './result-limits.js'

const CONTEXT = BACKGROUND_CONTEXT

const noisy = (count: number, line = 'swig/python detected a memory leak') =>
  Array.from({ length: count }, () => line).join('\n')

describe('collapseRepeats', () => {
  it('turns a run of identical lines into one line and a count', () => {
    const text = `start\n${noisy(6_000)}\ndone`

    const collapsed = collapseRepeats(text)

    expect(collapsed.split('\n')).toEqual([
      'start',
      'swig/python detected a memory leak  [6000 identical lines]',
      'done',
    ])
  })

  it('leaves a pair alone, and leaves blank-line runs alone', () => {
    expect(collapseRepeats('a\na')).toBe('a\na')
    expect(collapseRepeats('a\n\n\n\nb')).toBe('a\n\n\n\nb')
  })

  it('keeps distinct lines in their order', () => {
    expect(collapseRepeats('a\nb\nc')).toBe('a\nb\nc')
  })
})

describe('elideMiddle', () => {
  it('keeps the head and the tail of a long result, and says how much went', () => {
    const lines = Array.from({ length: 400 }, (_, index) => `line ${String(index)}`)

    const elided = elideMiddle(lines.join('\n'), 10).split('\n')

    expect(elided[0]).toBe('line 0')
    expect(elided.at(-1)).toBe('line 399')
    expect(elided).toContain('[... 380 lines elided ...]')
  })

  it('leaves a result that fits exactly as it is', () => {
    const text = Array.from({ length: 20 }, (_, index) => `line ${String(index)}`).join('\n')

    expect(elideMiddle(text, 10)).toBe(text)
  })
})

describe('boundResult', () => {
  it('collapses before it elides, so repetition does not eat the budget for what matters', () => {
    const text = `build start\n${noisy(5_000)}\nexit 1`

    const bounded = boundResult(text)

    expect(bounded).toContain('build start')
    expect(bounded).toContain('exit 1')
    expect(bounded).toContain('[5000 identical lines]')
    expect(bounded.length).toBeLessThan(200)
  })
})

describe('the hook that applies them', () => {
  it('bounds a noisy result before the model reads it, and leaves a small one untouched', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const limits = createResultLimitsExtension()
    const noisyTool = defineTool({
      name: 'noisy',
      description: 'Prints the same warning many times.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        return { output: [{ type: 'text' as const, text: `start\n${noisy(5_000)}\nexit 1` }] }
      },
    })
    const quietTool = defineTool({
      name: 'quiet',
      description: 'Prints one line.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        return { output: [{ type: 'text' as const, text: 'nothing to see' }] }
      },
    })
    const registry = createRegistry()
    registry.install(limits)
    registry.install(defineExtension({ name: 'fixture-tools', tools: [noisyTool, quietTool] }))
    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry }, CONTEXT)
    try {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: {
            model: { provider: 'faux', modelId: 'parent' },
            thinkingLevel: 'low',
            extensions: [limits, { name: 'fixture-tools' }],
            tools: [noisyTool, quietTool],
          },
        },
        CONTEXT,
      )
      faux.setResponses([
        () => fauxAssistantMessage(
          [fauxToolCall('noisy', {}), fauxToolCall('quiet', {})],
          { stopReason: 'toolUse' },
        ),
        () => fauxAssistantMessage('done'),
      ])
      const submission = await conversation.submit({ type: 'input', content: 'go' }, CONTEXT)
      await submission.wait(CONTEXT)

      const page = await conversation.entries({ order: 'ascending' }, 100, undefined, CONTEXT)
      const results = page.items
        .flatMap((entry) => entry.model ?? [])
        .filter((message) => message.role === 'toolResult')
        .map((message) => (message.role === 'toolResult' ? message.content : []))
      const texts = results.map((content) => content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(''))

      expect(texts[0]).toContain('[5000 identical lines]')
      expect(texts[0]).toContain('exit 1')
      expect(texts[1]).toBe('nothing to see')
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  }, 30_000)
})
