import { describe, expect, it } from 'vitest'

import type { TurnReminderInput } from '../agents/turn-reminder.js'
import { renderUnchangedReminder } from '../agents/turn-reminder.js'
import { promptRenderEvent, reminderModeOf } from './prompt.js'

/** The reminder's inputs, with everything optional left out: what a turn offers when it has nothing to say about itself. */
const input = (overrides: Partial<TurnReminderInput> = {}): TurnReminderInput => ({
  instructions: 'be terse',
  tools: [],
  subagents: [],
  skills: [],
  ...overrides,
})

describe('reminderModeOf', () => {
  it('is none when the turn carried no reminder, and full when it carried the whole account', () => {
    expect(reminderModeOf(input(), undefined)).toBe('none')
    expect(reminderModeOf(input(), 'Cake appends this to every message you answer.\n\nThe whole account.')).toBe('full')
  })

  it('is digest exactly when the text is the shortened form, which is what the doc counts', () => {
    const pinned = input({ state: 'decided: the schema stays plain' })
    const digest = renderUnchangedReminder(pinned)
    expect(digest).toBeDefined()
    expect(reminderModeOf(pinned, digest)).toBe('digest')
    // The same facts, told in full, are not the digest: the mode follows the text, not the offer.
    expect(reminderModeOf(pinned, `${digest ?? ''}\n\nThe whole account.`)).toBe('full')
  })
})

describe('promptRenderEvent', () => {
  it('sizes each layer it composed, and stores no prompt text', () => {
    const facts = input({
      instructions: 'be terse',
      repositoryInstructions: 'run pnpm test',
      tools: [{ name: 'read', description: 'Read a file.' }, { name: 'bash', description: 'Run a command.' }],
      skills: [{ name: 'schematic', description: 'Review a schematic.' }],
      subagents: [{
        id: 'a',
        name: 'reviewer',
        description: 'Reviews the work',
        modelId: 'a-model',
        thinkingLevel: 'low',
        allowedModels: [],
      }],
    })
    const event = promptRenderEvent({
      conversationId: 7,
      projectId: 'project-1',
      agentId: 'agent-1',
      model: 'a-model',
      input: facts,
      reminder: 'Cake appends this to every message you answer.\n\nNothing changed.',
    })

    expect(event).toMatchObject({
      kind: 'prompt.render',
      conversationId: 7,
      projectId: 'project-1',
      agentId: 'agent-1',
      model: 'a-model',
      outcome: 'full',
    })
    expect(event.payload).toMatchObject({
      reminderMode: 'full',
      layerBytes: { instructions: 8, reminder: 64, repositoryInstructions: 13 },
      // Four bytes a token, rounded up: an estimate the same across turns, not a provider's own count.
      layerTokens: { instructions: 2, reminder: 16, repositoryInstructions: 4 },
      tools: 2,
      skills: 1,
      subagents: 1,
      todos: 0,
      hasState: false,
      hasSnapshot: false,
    })
    expect(event.bytesIn).toBe(8 + 64 + 13)
    // The text itself never enters the row: a stored payload is sizes and counts.
    expect(JSON.stringify(event)).not.toContain('be terse')
    expect(JSON.stringify(event)).not.toContain('run pnpm test')
  })
})
