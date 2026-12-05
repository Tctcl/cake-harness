import { describe, expect, it } from 'vitest'

import type { ChatDelegation, ChatLive, ChatLiveTool } from './chat-api.ts'
import { delegationIsFinished, delegationPhaseOf } from './delegation-phase.ts'

const NO_LIVE: ChatLive = { blocks: [], tools: [], turns: 0, compacting: 0, failure: null }

const tool = (overrides: Partial<ChatLiveTool>): ChatLiveTool => ({
  id: 'call-1',
  name: 'bash',
  status: 'running',
  output: null,
  droppedBytes: 0,
  droppedLines: 0,
  diagnostics: [],
  question: null,
  approval: null,
  ...overrides,
})

const delegation = (
  status: ChatDelegation['status'],
  live: ChatLive = NO_LIVE,
): Pick<ChatDelegation, 'status' | 'live'> => ({ status, live })

describe('delegationPhaseOf', () => {
  it('reads a stored status as it is', () => {
    expect(delegationPhaseOf(delegation('done'))).toBe('done')
    expect(delegationPhaseOf(delegation('failed'))).toBe('failed')
    expect(delegationPhaseOf(delegation('running'))).toBe('running')
  })

  it('reads a child parked at an approval gate as waiting, not as working', () => {
    const parked = tool({
      status: 'sleeping',
      approval: { tool: 'bash', arguments: '{"command":"rm -rf build"}', reason: 'outside the workspace' },
    })

    expect(delegationPhaseOf(delegation('running', { ...NO_LIVE, tools: [parked] }))).toBe('waiting')
  })

  it('reads a child parked on its own question as waiting', () => {
    const asking = tool({
      name: 'ask_user',
      status: 'waiting',
      question: { text: 'Which branch?', options: [], allowFreeText: true },
    })

    expect(delegationPhaseOf(delegation('running', { ...NO_LIVE, tools: [asking] }))).toBe('waiting')
  })

  it('keeps a running child running while its calls still work', () => {
    // A finished call, and a question that was already answered, are not a child waiting on anybody.
    const settled = [
      tool({ status: 'done' }),
      tool({ id: 'call-2', name: 'ask_user', status: 'running', question: null }),
    ]

    expect(delegationPhaseOf(delegation('running', { ...NO_LIVE, tools: settled }))).toBe('running')
  })

  it('never calls a finished child waiting, whatever its last frame left behind', () => {
    const parked = tool({ status: 'sleeping', approval: { tool: 'bash', arguments: '{}', reason: 'asked' } })

    expect(delegationPhaseOf(delegation('failed', { ...NO_LIVE, tools: [parked] }))).toBe('failed')
  })
})

describe('delegationIsFinished', () => {
  it('moves every terminal status to the finished section', () => {
    expect(delegationIsFinished({ status: 'running' })).toBe(false)
    expect(delegationIsFinished({ status: 'done' })).toBe(true)
    expect(delegationIsFinished({ status: 'failed' })).toBe(true)
  })
})
