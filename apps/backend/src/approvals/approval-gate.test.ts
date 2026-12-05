import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import { describe, expect, it } from 'vitest'

import { APPROVAL_DECISION, approvalGate, approvalOf } from './approval-gate.js'
import type { ApprovalCard, ApprovalGateApi, ToolApprovalRecord } from './approval-gate.js'
import type { PermissionMode } from './permission-mode.js'
import { DEFAULT_APPROVAL_POLICY, layerPolicies } from './policy.js'

const WORKSPACE = '/home/dev/workspace'

interface FakeState {
  readonly details: ApprovalCard[]
  decision: unknown
  approved: readonly string[]
  readonly keys: string[]
  /** The audit entries a call the conversation's mode let through left. */
  readonly recorded: ToolApprovalRecord[]
}

/** A tool call's api, narrowed to what the gate reads and writes: a signal, a document, and the details it publishes. */
const fakeApi = (
  options: {
    readonly checkpoint?: JsonValue | undefined
    readonly wake?: boolean
    readonly state?: Partial<FakeState>
    readonly conversationId?: number
    readonly calledByTool?: boolean
    readonly mode?: PermissionMode
  } = {},
): { readonly api: ApprovalGateApi; readonly state: FakeState } => {
  const state: FakeState = {
    details: [],
    decision: options.state?.decision,
    approved: options.state?.approved ?? [],
    keys: [],
    recorded: [],
  }
  const api: ApprovalGateApi = {
    callId: 'call-1',
    conversationId: options.conversationId ?? 7,
    wake: options.wake === true ? { reason: 'signal', signal: APPROVAL_DECISION.name, key: 'call-1' } : undefined,
    checkpoint: options.checkpoint,
    env: { cwd: WORKSPACE },
    permissionMode: options.mode ?? 'ask',
    record: async (record) => {
      state.recorded.push(record)
    },
    calledByTool: async () => options.calledByTool === true,
    details: async (value: JsonValue, _context: Context) => {
      const card = approvalOf(value)
      if (card === undefined) throw new Error('the gate published something that is not a card')
      state.details.push(card)
    },
    readSignal: async (_token, key, _context) => {
      state.keys.push(key)
      if (state.decision === undefined) return undefined

      return { kind: 'value', value: state.decision }
    },
    snapshot: async (_token, _conversationId, _context) => ({ tools: [...state.approved] }),
  }

  return { api, state }
}

const gate = async (command: string, fake: { readonly api: ApprovalGateApi; readonly state: FakeState }) =>
  await approvalGate('bash', { command }, fake.api, BACKGROUND_CONTEXT, DEFAULT_APPROVAL_POLICY)

describe('a tool call at the approval gate', () => {
  it('runs at once when no rule matches, and publishes nothing', async () => {
    const fake = fakeApi()

    await expect(gate('pnpm test', fake)).resolves.toEqual({ kind: 'run' })
    expect(fake.state.details).toEqual([])
    expect(fake.state.keys).toEqual([])
  })

  it('parks on the call id with the card as its checkpoint, and publishes the card', async () => {
    const fake = fakeApi()

    const verdict = await gate('rm -rf node_modules', fake)

    expect(verdict).toEqual({
      kind: 'value',
      value: {
        kind: 'sleep',
        signals: [APPROVAL_DECISION.key('call-1')],
        checkpoint: {
          tool: 'bash',
          arguments: JSON.stringify({ command: 'rm -rf node_modules' }),
          reason: 'deletes a tree recursively',
        },
      },
    })
    // The chat draws this: who is waiting, what for, and why it stopped.
    expect(fake.state.details).toEqual([
      { tool: 'bash', arguments: JSON.stringify({ command: 'rm -rf node_modules' }), reason: 'deletes a tree recursively' },
    ])
  })

  it('runs when the person approved this call once', async () => {
    const fake = fakeApi({ wake: true, state: { decision: { decision: 'once' } } })

    await expect(gate('git push origin main', fake)).resolves.toEqual({ kind: 'run' })
  })

  it('runs a call whose tool the conversation already approved, without publishing a card', async () => {
    const fake = fakeApi({ state: { approved: ['bash'] } })

    await expect(gate('git push origin main', fake)).resolves.toEqual({ kind: 'run' })
    expect(fake.state.details).toEqual([])
    expect(fake.state.keys).toEqual([])
  })

  it('refuses with the reason the person gave, which is what the model reads', async () => {
    const fake = fakeApi({ wake: true, state: { decision: { decision: 'deny', reason: 'that remote is a mirror' } } })

    const verdict = await gate('git push origin main', fake)

    expect(verdict).toMatchObject({ kind: 'value', value: { isError: true } })
    const text = verdict.kind === 'value' ? JSON.stringify(verdict.value) : ''
    expect(text).toContain('bash did not run')
    expect(text).toContain('the user denied this call — that remote is a mirror')
  })

  it('refuses a call another tool made rather than running it unreviewed', async () => {
    const fake = fakeApi({ calledByTool: true })

    const verdict = await gate('git push origin main', fake)

    expect(verdict).toMatchObject({ kind: 'value', value: { isError: true } })
    expect(JSON.stringify(verdict)).toContain('a tool calling a tool cannot ask for one')
    expect(fake.state.details).toEqual([])
  })

  it('refuses at once when the policy denies the tool, without waiting for anybody', async () => {
    const denying = layerPolicies(DEFAULT_APPROVAL_POLICY, {
      tools: { bash: 'deny' },
      commands: [],
      outsideWorkspace: undefined,
    })
    const fake = fakeApi()

    const verdict = await approvalGate('bash', { command: 'ls' }, fake.api, BACKGROUND_CONTEXT, denying)

    expect(verdict).toMatchObject({ kind: 'value', value: { isError: true } })
    expect(JSON.stringify(verdict)).toContain('the approval policy denies this call — this agent sets bash to deny')
    expect(fake.state.details).toEqual([])
  })

  it('parks again after a restart that carried no decision, without republishing the card', async () => {
    const checkpoint = { tool: 'bash', arguments: '{}', reason: 'deletes a tree recursively' }
    const fake = fakeApi({ checkpoint })

    await expect(gate('rm -rf node_modules', fake)).resolves.toMatchObject({
      kind: 'value',
      value: { kind: 'sleep', checkpoint: { reason: 'deletes a tree recursively' } },
    })
    expect(fake.state.details).toEqual([])
  })

  it('refuses to invent a decision when it was woken without one', async () => {
    const fake = fakeApi({ wake: true })

    await expect(gate('rm -rf node_modules', fake)).rejects.toThrow(/without a committed decision/)
  })

  it('shows a long command clipped rather than whole', async () => {
    const fake = fakeApi()

    await gate(`rm -rf ${'x'.repeat(4000)}`, fake)
    const card = fake.state.details[0]
    expect(card?.arguments.length).toBeLessThan(1300)
    expect(card?.arguments.endsWith('\u2026')).toBe(true)
  })
})
