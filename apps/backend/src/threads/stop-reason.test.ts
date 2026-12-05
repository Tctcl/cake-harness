import type { LiveState, RunFailure } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import type { ThreadUpdate } from '../agent.js'
import type { TodoItem, TodoStatus } from './conversation-todos.js'
import type { StopRecord } from './stop-reason.js'
import { stopReasonOf } from './stop-reason.js'

// Task and entry ids are branded; these fixtures only need stable numeric identities.
const live = (state: LiveState): Readonly<LiveState> => state

const running = (): Readonly<LiveState> => live({
  run: { taskId: 4 as never, inputs: [], turns: 1 },
})

const ended = (failure: RunFailure): Readonly<LiveState> => live({ runFailure: failure })

const failure = (reason: RunFailure['reason'], detail?: string): RunFailure => ({
  taskId: 4 as never,
  inputs: [],
  reason,
  ...(detail === undefined ? {} : { detail }),
})

const parked = (name: string): Readonly<LiveState> => live({
  run: { taskId: 4 as never, inputs: [], turns: 1 },
  tools: [{ callId: 'call-1', name, status: 'sleeping', taskId: 5 as never }],
})

/** A call parked with the card an approval gate publishes; the key is the gate's own, not a test's idea of it. */
const awaitingApproval = (waiting: 'sleeping' | 'waiting' = 'sleeping'): Readonly<LiveState> => live({
  run: { taskId: 4 as never, inputs: [], turns: 1 },
  tools: [{
    callId: 'call-1',
    name: 'bash',
    status: waiting,
    taskId: 5 as never,
    details: { cakeApproval: { tool: 'bash', arguments: '{"command":"git push"}', reason: 'pushes to a remote' } },
  }],
})

/** A `delegate` call waiting on its child task, which is what the parent frame shows while a sub agent works. */
const delegating = (): Readonly<LiveState> => live({
  run: { taskId: 4 as never, inputs: [], turns: 1 },
  tools: [{
    callId: 'call-1',
    name: 'delegate',
    status: 'waiting',
    taskId: 5 as never,
    details: { delegationId: 'd-1', subagentId: 's-1', status: 'running' },
  }],
})

const item = (
  id: number,
  title: string,
  status: TodoStatus,
  results: TodoItem['results'] = {},
): TodoItem => ({
  id,
  position: id,
  title,
  detail: '',
  status,
  checks: [],
  results,
  verifiedEntry: null,
  verifiedAt: null,
  delegationId: null,
  startedAt: null,
  finishedAt: null,
  outcome: '',
})

const failedCheck = item(2, 'Build the app', 'in_progress', {
  typecheck: { passed: false, exitCode: 2, output: 'src/a.ts(1,1): error', at: 1, durationMs: 900 },
})

const passedCheck = item(3, 'Wire the form', 'in_progress', {
  build: { passed: true, exitCode: 0, output: '', at: 1, durationMs: 900 },
})

describe('stopReasonOf', () => {
  it('says nothing while a run is working', () => {
    expect(stopReasonOf({ live: running(), todos: [], recorded: undefined })).toBeNull()
  })

  it('names what a parked call is waiting for', () => {
    expect(stopReasonOf({ live: parked('ask_user'), todos: [], recorded: undefined })).toEqual({
      kind: 'waiting',
      waiting: 'question',
    })
    expect(stopReasonOf({ live: awaitingApproval(), todos: [], recorded: undefined })).toEqual({
      kind: 'waiting',
      waiting: 'approval',
    })
    // durable parks a `wait` on a child task too; the two statuses mean the same thing to the gate.
    expect(stopReasonOf({ live: awaitingApproval('waiting'), todos: [], recorded: undefined })).toEqual({
      kind: 'waiting',
      waiting: 'approval',
    })
  })

  it('is not waiting on a person for a call parked without a card', () => {
    // The reported bug: a `delegate` slot is `waiting` for its sub agent's whole run, and publishing no card meant the
    // chat said "waiting for your approval" with nothing to answer anywhere.
    expect(stopReasonOf({ live: delegating(), todos: [], recorded: undefined })).toBeNull()
    // A bare park, such as a call sleeping at its before-running gates, is not a question either.
    expect(stopReasonOf({ live: parked('bash'), todos: [], recorded: undefined })).toBeNull()
  })

  it('reads durable’s own account of why a run ended without an answer', () => {
    expect(stopReasonOf({ live: ended(failure('aborted')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'stopped' })
    expect(stopReasonOf({ live: ended(failure('turn_limit', '12 turns')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'budget', detail: '12 turns' })
    expect(stopReasonOf({ live: ended(failure('model_error', '429 too many requests')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'failed', detail: '429 too many requests' })
    expect(stopReasonOf({ live: ended(failure('no_model', 'deepseek-v4.1-flash')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'failed', detail: 'deepseek-v4.1-flash' })
  })

  it('names an exhausted allowance as its own reason, so the banner can say how long the wait is', () => {
    const detail = 'Claude Fable 5 is out of allowance on 2 accounts — the Work key account resets in 2 h 10 m.'

    expect(stopReasonOf({ live: ended(failure('model_error', detail)), todos: [], recorded: undefined })).toEqual({
      kind: 'exhausted',
      detail,
    })
  })

  it('counts an interrupted or cut-off run as a restart even without a record of its own', () => {
    expect(stopReasonOf({ live: ended(failure('interrupted', 'the model request was cut off once')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'restarted', resumed: false, detail: 'the model request was cut off once' })
    expect(stopReasonOf({ live: ended(failure('restart_limit')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'restarted', resumed: false, detail: null })
  })

  it('prefers Cake’s record over the aborted run its restart pass ended', () => {
    const recorded: StopRecord = { kind: 'restarted', resumed: false, detail: 'the thread was archived' }

    expect(stopReasonOf({ live: ended(failure('aborted')), todos: [], recorded })).toEqual({
      kind: 'restarted',
      resumed: false,
      detail: 'the thread was archived',
    })
  })

  it('says a restart was resumed, until the run it resumed answers', () => {
    const recorded: StopRecord = { kind: 'restarted', resumed: true, detail: null }

    expect(stopReasonOf({ live: undefined, todos: [], recorded })).toEqual({
      kind: 'restarted',
      resumed: true,
      detail: null,
    })
  })

  it('reports a session failure with its message, even while a frame still shows a run', () => {
    const recorded: StopRecord = { kind: 'session-failed', resumed: false, detail: 'storage rejected the commit' }

    expect(stopReasonOf({ live: running(), todos: [], recorded })).toEqual({
      kind: 'failed',
      detail: 'storage rejected the commit',
    })
  })

  it('names the check that is failing, and only one that failed', () => {
    expect(stopReasonOf({ live: undefined, todos: [passedCheck, failedCheck], recorded: undefined })).toEqual({
      kind: 'check',
      itemId: 2,
      title: 'Build the app',
      check: 'typecheck',
    })
    expect(stopReasonOf({ live: undefined, todos: [passedCheck], recorded: undefined }))
      .toEqual({ kind: 'completed' })
  })

  it('treats a reset or a continue with nothing to answer as done, not as a failure', () => {
    expect(stopReasonOf({ live: ended(failure('reset')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'completed' })
    expect(stopReasonOf({ live: ended(failure('nothing_to_answer')), todos: [], recorded: undefined }))
      .toEqual({ kind: 'completed' })
  })

  it('is exactly the reason the thread frame carries', () => {
    // The frame's field is this function's result type, so a drift between the two fails to compile here.
    const frame: Pick<ThreadUpdate, 'stop'> = {
      stop: stopReasonOf({ live: undefined, todos: [], recorded: undefined }),
    }

    expect(frame.stop).toEqual({ kind: 'completed' })
  })
})
