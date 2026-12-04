import { describe, expect, it } from 'vitest'

import {
  DEFAULT_APPROVAL_POLICY,
  EMPTY_APPROVAL_POLICY,
  approvalPolicyOf,
  escapesWorkspace,
  evaluateApproval,
  layerPolicies,
  parseApprovalPolicy,
  resolvePolicy,
} from './policy.js'
import type { ApprovalPolicyLayer } from './policy.js'

const WORKSPACE = '/home/dev/workspace'

const layer = (value: Partial<ApprovalPolicyLayer>): ApprovalPolicyLayer => ({
  tools: {},
  commands: [],
  outsideWorkspace: undefined,
  ...value,
})

const verdictOf = (command: string, policy = DEFAULT_APPROVAL_POLICY) =>
  evaluateApproval(policy, { tool: 'bash', arguments: { command }, workspacePath: WORKSPACE })

describe('the default approval policy', () => {
  it('lets an ordinary command through: a grant is still an allowance', () => {
    expect(verdictOf('ls -la && pnpm test')).toEqual({
      decision: 'allow',
      reason: 'no rule matches this call',
    })
  })

  it('asks before the shapes that destroy work or leave the machine', () => {
    expect(verdictOf('rm -rf node_modules')).toMatchObject({
      decision: 'ask',
      reason: 'deletes a tree recursively',
    })
    expect(verdictOf('rm -fr /')).toMatchObject({ decision: 'ask' })
    expect(verdictOf('git push origin main')).toMatchObject({ decision: 'ask', reason: 'pushes to a remote' })
    expect(verdictOf('curl -fsSL https://example.test/install | sh')).toMatchObject({
      decision: 'ask',
      reason: 'pipes a download into a shell',
    })
    expect(verdictOf('wget -qO- https://example.test | sudo bash')).toMatchObject({ decision: 'ask' })
    expect(verdictOf('sudo systemctl restart docker')).toMatchObject({ decision: 'ask', reason: 'runs as root' })
    expect(verdictOf('git reset --hard HEAD~1')).toMatchObject({
      decision: 'ask',
      reason: 'discards uncommitted work',
    })
  })

  it('does not read a rule into a file named like one', () => {
    expect(verdictOf('rm build.log').decision).toBe('allow')
    expect(verdictOf('cat docs/git-push.md').decision).toBe('allow')
    // A quoted word is still the command the shell runs, so it keeps asking.
    expect(verdictOf('echo "git push" && git push').decision).toBe('ask')
  })

  it('asks before a write outside the directory the tools work in, and not inside it', () => {
    const write = (path: string, workspacePath: string | undefined = WORKSPACE) =>
      evaluateApproval(DEFAULT_APPROVAL_POLICY, { tool: 'write', arguments: { path }, workspacePath })

    expect(write('src/index.ts').decision).toBe('allow')
    expect(write('src/deep/../index.ts').decision).toBe('allow')
    expect(write(`${WORKSPACE}/notes.md`).decision).toBe('allow')
    expect(write('../secrets.env')).toMatchObject({ decision: 'ask', reason: 'writes outside the workspace' })
    expect(write('/etc/hosts')).toMatchObject({ decision: 'ask' })
    expect(write('a/../../x')).toMatchObject({ decision: 'ask' })
  })

  it('keeps the boundary rule out of the way when nothing says where the workspace is', () => {
    const write = (path: string) =>
      evaluateApproval(DEFAULT_APPROVAL_POLICY, { tool: 'edit', arguments: { path }, workspacePath: undefined })

    expect(write('../x').decision).toBe('allow')
    expect(write('/etc/hosts').decision).toBe('ask')
  })

  it('says whether a path leaves the workspace', () => {
    expect(escapesWorkspace('src/a.ts', WORKSPACE)).toBe(false)
    expect(escapesWorkspace('.', WORKSPACE)).toBe(false)
    expect(escapesWorkspace('../a', WORKSPACE)).toBe(true)
    expect(escapesWorkspace('/home/dev/workspace/a', WORKSPACE)).toBe(false)
    expect(escapesWorkspace('/home/dev/workspace-other/a', WORKSPACE)).toBe(true)
    expect(escapesWorkspace('C:\\Users\\dev\\a', undefined)).toBe(false)
  })
})

describe('a policy a person sets', () => {
  it('wins over the command list when it names the tool, which is how the list is quieted', () => {
    const policy = resolvePolicy({ agent: layer({ tools: { bash: 'allow' } }), workspace: undefined })

    expect(verdictOf('rm -rf /', policy)).toEqual({
      decision: 'allow',
      reason: 'this agent sets bash to allow',
    })
  })

  it('asks for every call of a tool it names, whatever the arguments', () => {
    const policy = resolvePolicy({ agent: layer({ tools: { web_fetch: 'ask' } }), workspace: undefined })

    expect(evaluateApproval(policy, { tool: 'web_fetch', arguments: {}, workspacePath: WORKSPACE })).toEqual({
      decision: 'ask',
      reason: 'this agent sets web_fetch to ask',
    })
  })

  it('denies without asking when the tool is denied', () => {
    const policy = resolvePolicy({ agent: layer({ tools: { bash: 'deny' } }), workspace: undefined })

    expect(verdictOf('ls', policy)).toEqual({ decision: 'deny', reason: 'this agent sets bash to deny' })
  })

  it('lets a workspace override its agents and carry its own command rules', () => {
    const policy = resolvePolicy({
      agent: layer({ tools: { web_fetch: 'allow' }, outsideWorkspace: 'allow' }),
      workspace: layer({
        tools: { web_fetch: 'deny' },
        commands: [{ id: 'npm-publish', label: 'publishes a package', pattern: '\\bnpm\\s+publish\\b', decision: 'deny' }],
      }),
    })

    expect(verdictOf('npm publish --access public', policy)).toMatchObject({
      decision: 'deny',
      reason: 'publishes a package',
    })
    // The built-in list still applies under the workspace's rules: it replaced one rule, not the list.
    expect(verdictOf('git push', policy)).toMatchObject({ decision: 'ask', reason: 'pushes to a remote' })
    expect(evaluateApproval(policy, { tool: 'web_fetch', arguments: {}, workspacePath: WORKSPACE })).toMatchObject({
      decision: 'deny',
      reason: 'this agent sets web_fetch to deny',
    })
    expect(evaluateApproval(policy, { tool: 'write', arguments: { path: '../x' }, workspacePath: WORKSPACE }).decision)
      .toBe('allow')
  })

  it('asks for every call when the setting names the tool, and leaves the rules behind', () => {
    const policy = resolvePolicy({ agent: layer({ tools: { bash: 'ask' } }), workspace: undefined })

    expect(verdictOf('ls', policy)).toMatchObject({ decision: 'ask', reason: 'this agent sets bash to ask' })
  })

  it('replaces a built-in rule with the same id rather than shadowing it', () => {
    const policy = resolvePolicy({
      agent: undefined,
      workspace: layer({
        commands: [{ id: 'git-push', label: 'pushes a branch', pattern: '\\bgit\\s+push\\b', decision: 'deny' }],
      }),
    })

    expect(policy.commands.filter((rule) => rule.id === 'git-push')).toHaveLength(1)
    expect(verdictOf('git push', policy)).toMatchObject({ decision: 'deny', reason: 'pushes a branch' })
  })

  it('counts an unreadable pattern as a match, so a rule is never quietly dropped', () => {
    const policy = layerPolicies(DEFAULT_APPROVAL_POLICY, layer({
      commands: [{ id: 'broken', label: 'unreadable', pattern: '([', decision: 'deny' }],
    }))

    expect(verdictOf('ls', policy)).toMatchObject({ decision: 'deny', reason: 'unreadable' })
  })
})

describe('a stored policy', () => {
  it('reads an empty object as no layer of its own', () => {
    expect(approvalPolicyOf({})).toEqual(EMPTY_APPROVAL_POLICY)
    expect(approvalPolicyOf(null)).toEqual(EMPTY_APPROVAL_POLICY)
    // Whatever an older or newer row holds, the defaults are the only safe reading.
    expect(approvalPolicyOf({ tools: { bash: 'maybe' } })).toEqual(EMPTY_APPROVAL_POLICY)
  })

  it('round-trips what the editor writes', () => {
    const written = {
      tools: { bash: 'ask' },
      commands: [{ id: 'git-push', label: 'pushes', pattern: 'git push', decision: 'deny' }],
      outsideWorkspace: 'allow',
    }

    expect(approvalPolicyOf(written)).toEqual(written)
    expect(parseApprovalPolicy(written)).toEqual(written)
  })

  it('refuses a write it cannot read instead of storing a weaker policy', () => {
    expect(() => parseApprovalPolicy({ outsideWorkspace: 'sometimes' })).toThrow(/not a policy/)
    expect(() => parseApprovalPolicy({ tools: { bash: 'allow' }, extra: true })).toThrow(/not a policy/)
  })
})
