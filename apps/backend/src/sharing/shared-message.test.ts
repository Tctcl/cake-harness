import { describe, expect, it } from 'vitest'

import type { ChatMessage } from '../agent.js'
import { sharedMessages } from './shared-message.js'

const message = (overrides: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>): ChatMessage => ({
  text: '',
  blocks: [],
  stopReason: null,
  errorMessage: null,
  reason: null,
  ...overrides,
})

describe('sharedMessages', () => {
  it('keeps the words and drops the machinery behind them', () => {
    const shared = sharedMessages([
      message({ id: 1, role: 'user', text: 'Look at the build', blocks: [{ type: 'text', text: 'Look at the build' }] }),
      message({
        id: 2,
        role: 'assistant',
        text: 'It failed.',
        blocks: [
          { type: 'thinking', text: 'secret reasoning', redacted: false },
          { type: 'toolCall', callId: 'call-1', name: 'bash', arguments: '{"command":"rm -rf /tmp/x"}' },
          { type: 'text', text: 'It failed.' },
        ],
      }),
    ])

    expect(shared).toEqual([
      { id: 1, role: 'user', text: 'Look at the build' },
      { id: 2, role: 'assistant', text: 'It failed.' },
    ])
    expect(JSON.stringify(shared)).not.toContain('secret reasoning')
    expect(JSON.stringify(shared)).not.toContain('rm -rf')
  })

  it('never publishes a context line, which carries the system prompt and the offered tools', () => {
    const shared = sharedMessages([
      message({
        id: 3,
        role: 'context',
        text: '',
        sections: [{ key: 'cake-system', text: 'You are Cake and your secret is hunter2' }],
        toolsAdded: ['bash'],
      }),
      message({ id: 4, role: 'compaction', text: 'summary of everything' }),
      message({ id: 5, role: 'reset', text: 'old prompt' }),
      message({ id: 6, role: 'switch', text: 'Plan' }),
      message({ id: 7, role: 'job', text: 'job output', job: { id: 1, tool: 'bash', label: 'build', failed: false } }),
      message({
        id: 8,
        role: 'check',
        text: 'checks passed',
        check: { itemId: 1, title: 'it', passed: true, checks: [] },
      }),
    ])

    expect(shared).toEqual([])
  })

  it('drops a line with no words rather than an empty bubble', () => {
    expect(sharedMessages([message({ id: 9, role: 'assistant', text: '   ' })])).toEqual([])
  })
})
