import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { parseRepoChecks } from '../capabilities/repo-checks.js'
import type { CallableSubagent } from '../subagents/subagent-repository.js'
import type { TodoItem } from '../threads/conversation-todos.js'
import { composeSystemAppend, DEFAULT_SUBAGENT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT } from '../agents/base-prompt.js'
import { PLAN_AGENT_INSTRUCTIONS } from '../agents/defaults.js'
import {
  GLOBAL_EXPLORE_DESCRIPTION,
  GLOBAL_EXPLORE_INSTRUCTIONS,
  GLOBAL_EXPLORE_NAME,
  GLOBAL_EXPLORE_TOOL_NAMES,
  GLOBAL_PLAN_TOOL_NAMES,
} from '../agents/global-defaults.js'
import { renderReminder, renderUnchangedReminder } from '../agents/turn-reminder.js'
import type { ReminderTool, TurnReminderInput } from '../agents/turn-reminder.js'

/**
 * The prompt text Cake composes, captured byte for byte before the strings moved into a registry. Anything that moves a
 * word, a blank line or a comma fails here, which is what makes the refactor a refactor.
 *
 * The inputs are the seeded profiles' own instructions and tool names; the tool *descriptions* are stand-ins, because
 * they belong to a separate issue and the reminder only names each tool. The expectation files are committed rather than
 * snapshotted on the fly: a diff of the prompt text is the point, and an auto-updating snapshot would hide it.
 */
const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8').replace(/\n$/, '')

const NOW = 1_700_000_000_000

/** A stand-in description: the fixture captures the prompt's skeleton, and tool descriptions are a separate issue. */
const tool = (name: string): ReminderTool => ({ name, description: `The ${name} tool, in one sentence.` })

const explore: CallableSubagent = {
  id: '5f0b4c62-2c4a-4f7e-9d31-9c1f4f2b7a10',
  name: GLOBAL_EXPLORE_NAME,
  description: GLOBAL_EXPLORE_DESCRIPTION,
  modelId: 'default',
  thinkingLevel: 'low',
  allowedModels: ['default'],
}

const reviewer: CallableSubagent = {
  id: '8c7d2b41-6a3e-4b58-9f0d-2e5a1c9b4d77',
  name: 'Reviewer',
  description: 'Reviews one change against the request and reports confirmed findings only',
  modelId: 'anthropic:claude-opus-4',
  thinkingLevel: 'high',
  allowedModels: ['default', 'anthropic:claude-opus-4'],
}

const environment = {
  os: 'Debian GNU/Linux 12 (bookworm)',
  shell: 'bash',
  network: true,
  sudo: 'without password',
  bootedAt: NOW - 5_400_000,
  present: ['git', 'node', 'pnpm', 'ripgrep', 'python3', 'docker', 'jq', 'kicad', 'pdftotext', 'imagemagick'],
  absent: ['rustc', 'go'],
} as const

const todos: readonly TodoItem[] = [
  {
    id: 1,
    position: 0,
    title: 'Read the renderer before changing it',
    detail: '',
    status: 'done',
    checks: [],
    results: {},
    verifiedEntry: null,
    verifiedAt: null,
    delegationId: null,
    startedAt: NOW - 3_600_000,
    finishedAt: NOW - 3_000_000,
    outcome: 'Layout and paint are separate modules.',
  },
  {
    id: 2,
    position: 1,
    title: 'Move the panel geometry into the solver',
    detail: '',
    status: 'in_progress',
    checks: [{ kind: 'repo', name: 'typecheck' }],
    results: {},
    verifiedEntry: null,
    verifiedAt: null,
    delegationId: null,
    startedAt: NOW - 1_800_000,
    finishedAt: null,
    outcome: '',
  },
  {
    id: 3,
    position: 2,
    title: 'Prove the cursor lands on the nearest key',
    detail: '',
    status: 'pending',
    checks: [],
    results: {},
    verifiedEntry: null,
    verifiedAt: null,
    delegationId: null,
    startedAt: null,
    finishedAt: null,
    outcome: '',
  },
]

const repoChecks = parseRepoChecks(JSON.stringify({
  checks: {
    typecheck: { command: 'pnpm typecheck', expect: { kind: 'exit', code: 0 } },
    lint: { command: 'pnpm lint', expect: { kind: 'exit', code: 0 } },
  },
}))

/** Every section the reminder can carry, so the largest render is captured too. */
const granted: TurnReminderInput = {
  instructions: 'Act as a reviewer for this project and quote the line you are judging.',
  tools: [
    'read', 'write', 'edit', 'bash', 'grep', 'find', 'ls', 'git', 'render', 'web_fetch',
    'ask_user', 'todo_update', 'todo_complete', 'project_read', 'project_item_add', 'project_link',
    'delegate', 'state', 'artifact_send', 'snapshots',
  ].map(tool),
  subagents: [explore, reviewer],
  skills: [
    { name: 'pdf', description: 'Extract text and tables from PDF files' },
    { name: 'kicad', description: '' },
  ],
  environment,
  environmentRestored: true,
  snapshot: 'Since your last turn: 12 files changed, 1 deleted, 1 added',
  state: 'Rail: 51 V.\nOpen: the FET part number.\nDead end: autorouting the differential pair.',
  todos,
  repoChecks,
  repositoryInstructions: 'Repository rules (AGENTS.md):\n- Read the file before editing it.\n- One concept per file.',
  now: NOW,
}

/** One case per profile the install seeds, plus the two extremes of an offer. */
interface Case {
  readonly profile: string
  /** Which of the two app-owned system prompts this profile's conversation carries. */
  readonly system: 'app' | 'subagent'
  /** The agent's own append, as the agent editor stores it; '' is the seeded state of all four profiles. */
  readonly append: string
  readonly input: TurnReminderInput
}

const CASES: Readonly<Record<string, Case>> = {
  general: {
    profile: 'General',
    system: 'app',
    append: '',
    input: {
      instructions: '',
      tools: ['ask_user', 'web_fetch', 'todo_update', 'project_read'].map(tool),
      subagents: [explore],
      skills: [],
    },
  },
  build: {
    profile: 'Build',
    system: 'app',
    append: '',
    input: {
      instructions: '',
      tools: ['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls', 'git', 'render'].map(tool),
      subagents: [explore],
      skills: [{ name: 'pdf', description: 'Extract text and tables from PDF files' }],
      environment,
      now: NOW,
    },
  },
  plan: {
    profile: 'Plan',
    system: 'app',
    append: '',
    input: {
      instructions: PLAN_AGENT_INSTRUCTIONS,
      tools: GLOBAL_PLAN_TOOL_NAMES.map(tool),
      subagents: [],
      skills: [],
      environment,
      now: NOW,
    },
  },
  explore: {
    profile: 'Explore',
    system: 'subagent',
    append: '',
    input: {
      instructions: GLOBAL_EXPLORE_INSTRUCTIONS,
      tools: GLOBAL_EXPLORE_TOOL_NAMES.map(tool),
      subagents: [],
      skills: [],
      environment,
      now: NOW,
    },
  },
  granted: {
    profile: 'every section',
    system: 'app',
    append: 'Review with the project rules in mind, and name the file at every finding.',
    input: granted,
  },
  'no-tools': {
    profile: 'no tools',
    system: 'app',
    append: '',
    input: { instructions: '', tools: [], subagents: [], skills: [] },
  },
}

const systemPromptOf = (profile: Case): string =>
  profile.system === 'subagent' ? DEFAULT_SUBAGENT_SYSTEM_PROMPT : DEFAULT_SYSTEM_PROMPT

describe('the prompt text Cake composes', () => {
  for (const [name, profile] of Object.entries(CASES)) {
    it(`renders the ${profile.profile} profile exactly as committed`, () => {
      const system = profile.system === 'subagent' ? 'subagent-system-prompt' : 'app-system-prompt'
      expect(systemPromptOf(profile)).toBe(fixture(system))
      expect(composeSystemAppend(profile.append) ?? null).toBe(profile.append === '' ? null : profile.append)

      const reminder = renderReminder(profile.input)
      // A conversation with nothing to offer carries no reminder at all rather than an empty block.
      if (name === 'no-tools') expect(reminder).toBeUndefined()
      if (reminder !== undefined) expect(reminder).toBe(fixture(`${name}-reminder`))
    })
  }

  it('renders the digest line for an offer that did not change', () => {
    expect(renderUnchangedReminder(granted)).toBe(fixture('granted-digest'))
  })
})
