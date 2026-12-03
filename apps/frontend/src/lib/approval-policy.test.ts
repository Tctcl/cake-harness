import { describe, expect, it } from 'vitest'

import {
  EMPTY_APPROVAL_POLICY,
  approvalPolicyOf,
  commandRuleId,
  withCommandRule,
  withOutsideWorkspace,
  withToolDecision,
  withoutCommandRule,
} from './approval-policy.ts'

describe('the approval policy a profile edits', () => {
  it('drops a tool back to inherit rather than storing a fourth decision', () => {
    const asking = withToolDecision(EMPTY_APPROVAL_POLICY, 'bash', 'ask')
    expect(asking.tools).toEqual({ bash: 'ask' })
    expect(withToolDecision(asking, 'bash', undefined).tools).toEqual({})
  })

  it('keeps the other tools when one changes', () => {
    const policy = withToolDecision(withToolDecision(EMPTY_APPROVAL_POLICY, 'bash', 'ask'), 'write', 'deny')

    expect(policy.tools).toEqual({ bash: 'ask', write: 'deny' })
  })

  it('leaves the workspace boundary out when it inherits', () => {
    const decided = withOutsideWorkspace(EMPTY_APPROVAL_POLICY, 'deny')
    expect(decided.outsideWorkspace).toBe('deny')
    expect(withOutsideWorkspace(decided, undefined)).toEqual(EMPTY_APPROVAL_POLICY)
  })

  it('replaces a rule with the same id and removes only the one asked for', () => {
    const first = withCommandRule(EMPTY_APPROVAL_POLICY, {
      id: 'git-push',
      label: 'pushes',
      pattern: 'git push',
      decision: 'ask',
    })
    const replaced = withCommandRule(first, { ...first.commands[0]!, decision: 'deny' })
    const second = withCommandRule(replaced, {
      id: 'npm-publish',
      label: 'publishes',
      pattern: 'npm publish',
      decision: 'deny',
    })

    expect(replaced.commands).toEqual([{ id: 'git-push', label: 'pushes', pattern: 'git push', decision: 'deny' }])
    expect(withoutCommandRule(second, 'git-push').commands.map((rule) => rule.id)).toEqual(['npm-publish'])
  })

  it('names a new rule after its label and keeps that name unique', () => {
    const taken = [
      { id: 'npm-publish', label: 'Publishes', pattern: 'x', decision: 'ask' as const },
      { id: 'npm-publish-2', label: 'Publishes', pattern: 'y', decision: 'ask' as const },
    ]

    expect(commandRuleId('NPM publish', taken)).toBe('npm-publish-3')
    expect(commandRuleId('  ', [])).toBe('rule')
    expect(commandRuleId('docker push', [])).toBe('docker-push')
  })

  it('reads a missing policy as one that decides nothing', () => {
    expect(approvalPolicyOf(undefined)).toEqual(EMPTY_APPROVAL_POLICY)
  })
})
