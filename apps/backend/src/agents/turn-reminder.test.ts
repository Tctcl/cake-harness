import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux'
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript'
import { Harness, MemoryStorage, createRegistry } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { chatMessages } from '../agent.js'
import { parseRepoChecks } from '../capabilities/repo-checks.js'
import type { CallableSubagent } from '../subagents/subagent-repository.js'
import type { TodoItem } from '../threads/conversation-todos.js'
import { createCakeExtension } from './cake-extension.js'
import { readPreviousTurn } from './previous-turn.js'
import {
  basisOf,
  offerReminder,
  reminderBasis,
  reminderOf,
  renderReminder,
  renderUnchangedReminder,
  restoredSince,
  snapshotBaseOf,
  toolPurpose,
  turnSubmission,
} from './turn-reminder.js'
import type { ReminderTool } from './turn-reminder.js'

const CONTEXT = BACKGROUND_CONTEXT

const tool = (name: string, description: string): ReminderTool => ({ name, description })

const READ = tool('read', 'Read the contents of a file. Supports text files and images.')
const BASH = tool('bash', 'Execute a bash command in the current working directory.')

const reviewer: CallableSubagent = {
  id: '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80',
  name: 'Reviewer',
  description: 'Reviews one focused task',
  modelId: 'default',
  thinkingLevel: 'medium',
  allowedModels: ['default', 'other'],
}

const auditor: CallableSubagent = {
  id: '6e5f4071-8c9d-4e2f-8a3b-4c5d6e7f8091',
  name: 'Auditor',
  description: 'Audits a change',
  modelId: 'other',
  thinkingLevel: 'low',
  allowedModels: ['other'],
}

const plain = { instructions: '', tools: [], subagents: [], skills: [] } as const

/** The clock the suite renders against: an uptime is a difference of instants, not of wall clocks. */
const NOW = 1_700_000_000_000

describe('renderReminder', () => {
  it('carries the instructions first, then tools, sub agents and skills', () => {
    const reminder = renderReminder({
      instructions: ' Answer in French. ',
      tools: [READ, BASH],
      subagents: [reviewer],
      skills: [{ name: 'pdf', description: 'Extracts text from PDFs' }],
    })

    expect(reminder).toContain('Answer in French.')
    expect(reminder).toContain('read (Read the contents of a file.)')
    expect(reminder).toContain('bash (Execute a bash command in the current working directory.)')
    expect(reminder).toContain(`${reviewer.name} (${reviewer.id}): Reviews one focused task`)
    expect(reminder).toContain('default model default; allowed models default, other')
    expect(reminder).toContain('pdf (Extracts text from PDFs)')

    // The model reads the instructions before the account of what it can use.
    expect(reminder?.indexOf('Answer in French.') ?? 0).toBeLessThan(reminder?.indexOf('Tools:') ?? 0)
  })

  it('drops a section it has nothing to say about and is undefined when none is left', () => {
    const reminder = renderReminder({ ...plain, tools: [READ] })

    expect(reminder).toContain('Tools: read (Read the contents of a file.)')
    expect(reminder).not.toContain('Instructions')
    expect(reminder).not.toContain('Sub agents')
    expect(reminder).not.toContain('Skills')
    expect(renderReminder(plain)).toBeUndefined()
  })

  it('describes the container so the agent does not have to probe it', () => {
    const reminder = renderReminder({
      ...plain,
      tools: [READ],
      now: NOW,
      environment: {
        os: 'Debian GNU/Linux 12 (bookworm)',
        shell: 'bash',
        network: true,
        sudo: 'without password',
        bootedAt: NOW - 5_400_000,
        present: ['git', 'node', 'pnpm'],
        absent: ['kicad', 'pdftotext'],
      },
    })

    expect(reminder).toContain('Environment: Debian GNU/Linux 12 (bookworm), bash shell, network reachable, sudo without password')
    expect(reminder).toContain('Installed: git, node, pnpm')
    expect(reminder).toContain('Not installed: kicad, pdftotext')
    expect(reminder).toContain('up 1h 30m')
    expect(reminder).toContain('Persistence: /home/dev survives a container recreate')
  })

  it('reads the uptime from the boot instant, so a cached manifest does not under-report it', () => {
    const environment = {
      os: null,
      shell: 'bash',
      network: null,
      sudo: 'unavailable' as const,
      bootedAt: NOW - 90_000,
      present: [],
      absent: [],
    }

    // A minute after the probe the same manifest says a minute more, because the fact is when it booted.
    expect(renderReminder({ ...plain, environment, now: NOW })).toContain('up 2m')
    expect(renderReminder({ ...plain, environment, now: NOW + 60_000 })).toContain('up 3m')
    // The boundary a reader expects: under a minute is seconds, from a minute on it is minutes.
    expect(renderReminder({ ...plain, environment, now: NOW - 31_000 })).toContain('up 59s')
    expect(renderReminder({ ...plain, environment, now: NOW - 30_000 })).toContain('up 1m')
  })

  it('says the container was recreated when it booted after the last message', () => {
    const environment = {
      os: null,
      shell: 'bash',
      network: true,
      sudo: 'without password' as const,
      bootedAt: NOW - 90_000,
      present: ['git'],
      absent: ['kicad'],
    }

    const reminder = renderReminder({ ...plain, tools: [READ], environment, environmentRestored: true, now: NOW })

    expect(reminder).toContain('up 2m')
    expect(reminder).toContain('Restored since your last message')
    expect(reminder).toContain('everything installed in /usr is gone')
    // The same container, not a new one: no alarm.
    expect(renderReminder({ ...plain, tools: [READ], environment, environmentRestored: false, now: NOW }))
      .not.toContain('Restored since your last message')
  })

  it('says nothing about an environment it could not read, rather than "unknown"', () => {
    const reminder = renderReminder({
      ...plain,
      tools: [READ],
      environment: { os: null, shell: 'sh', network: null, sudo: 'unavailable', bootedAt: null, present: [], absent: [] },
    })

    expect(reminder).toContain('Environment: sh shell')
    expect(reminder).not.toContain('Installed:')
    expect(reminder).not.toContain('Not installed:')
    expect(reminder).not.toContain('sudo')
  })

  it('leaves the environment out entirely when a conversation has no container', () => {
    expect(renderReminder({ ...plain, tools: [READ] })).not.toContain('Environment:')
  })

  it('shortens a long tool list instead of printing the whole image', () => {
    const reminder = renderReminder({
      ...plain,
      environment: {
        os: null,
        shell: 'bash',
        network: false,
        sudo: 'needs a password',
        bootedAt: null,
        present: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'],
        absent: [],
      },
    })

    expect(reminder).toContain('Installed: a, b, c, d, e, f, g, h and 2 more')
    expect(reminder).toContain('no network')
    expect(reminder).toContain('sudo needs a password')
  })

  it('repeats the block the agent pinned, which is what survives a compaction', () => {
    const reminder = renderReminder({
      ...plain,
      tools: [READ],
      state: 'Rail: 51 V.\nOpen: FET part.\nDead end: Freerouting.',
    })

    expect(reminder).toContain('Pinned state (yours, from earlier turns):\nRail: 51 V.')
    expect(reminder).toContain('Dead end: Freerouting.')
    expect(renderReminder({ ...plain, tools: [READ] })).not.toContain('Pinned state')
  })

  it('stays small: a typical agent is well under 300 tokens', () => {
    const reminder = renderReminder({
      instructions: 'Prefer the smallest change that solves the request.',
      tools: [
        tool('read', 'Read the contents of a file. Supports text files and images.'),
        tool('write', 'Write content to a file. Creates the file if it does not exist.'),
        tool('edit', 'Edit a single file using exact text replacement.'),
        tool('bash', 'Execute a bash command in the current working directory.'),
        tool('grep', 'Search file contents for a pattern.'),
        tool('find', 'Find files by name or glob.'),
        tool('ls', 'List a directory.'),
        tool('git', 'Run one of the read-only git subcommands.'),
        tool('web_fetch', 'Fetch a public URL and return it as text.'),
      ],
      subagents: [reviewer, auditor],
      skills: [],
    })
    // Rough English tokenisation is enough to catch a reminder that stopped being compact.
    const tokens = (reminder ?? '').trim().split(/\s+/).length

    expect(tokens).toBeLessThan(300)
  })
})

describe('toolPurpose', () => {
  it('keeps the first sentence, on one line, clipped when it runs long', () => {
    expect(toolPurpose('Read a file. Also images.')).toBe('Read a file.')
    expect(toolPurpose('No full stop here')).toBe('No full stop here')
    expect(toolPurpose(`${'word '.repeat(40)}end.`)).toHaveLength(80)
    expect(toolPurpose('Two\nlines. Then more.')).toBe('Two lines.')
  })
})

describe('the one line about the project', () => {
  const line = 'Since your last turn: 12 files changed, 1 deleted, 1 added'

  it('rides in the turn-specific half, so it is repeated while the offer is not', () => {
    const environment = {
      os: null,
      shell: 'bash',
      network: true,
      sudo: 'without password' as const,
      bootedAt: NOW - 90_000,
      present: ['git'],
      absent: [],
    }

    expect(renderReminder({ ...plain, tools: [READ], snapshot: line, environment, now: NOW })).toContain(line)
    // The shortened reminder exists because the offer did not change; the project did, so it still says so.
    expect(renderUnchangedReminder({ ...plain, tools: [READ], snapshot: line, environment, now: NOW })).toContain(line)
  })

  it('is not part of the basis the next turn compares, because it changes every turn', () => {
    expect(reminderBasis({ ...plain, tools: [READ], snapshot: line })).toBe(reminderBasis({ ...plain, tools: [READ] }))
  })

  it('is a reminder of its own when there is nothing else to say', () => {
    expect(renderUnchangedReminder({ ...plain, snapshot: line })).toContain(line)
    expect(renderReminder({ ...plain, snapshot: line })).toContain(line)
    // Without it, and with nothing else to say, there is no reminder at all.
    expect(renderReminder(plain)).toBeUndefined()
  })

  it('records the store commit it ended at, so the next reminder measures from there', () => {
    const submission = turnSubmission('hello', 'the reminder', 'basis-1', 'abc123')
    const data = (submission as { entry: { data: unknown } }).entry.data

    expect(data).toMatchObject({ reminder: 'the reminder', basis: 'basis-1', snapshot: 'abc123' })
    expect(snapshotBaseOf(data)).toBe('abc123')
    expect(snapshotBaseOf({ reminder: 'the reminder' })).toBeUndefined()
    expect(snapshotBaseOf({ snapshot: '' })).toBeUndefined()
    expect(turnSubmission('hello', 'the reminder')).toMatchObject({ entry: { data: { reminder: 'the reminder' } } })
  })
})

describe('turnSubmission', () => {
  it('appends the reminder as a second block of the same user message and records it on the entry', () => {
    expect(turnSubmission('hello', 'the reminder')).toEqual({
      type: 'input',
      content: [
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'the reminder' },
      ],
      entry: { kind: 'cake.turn', data: { reminder: 'the reminder' } },
    })
  })

  it('sends the plain message when there is no reminder', () => {
    expect(turnSubmission('hello', undefined)).toEqual({ type: 'input', content: 'hello' })
  })
})

describe('a reminder that has not changed', () => {
  const environment = {
    os: null,
    shell: 'bash',
    network: true,
    sudo: 'without password' as const,
    bootedAt: NOW - 90_000,
    present: ['git'],
    absent: [],
  }
  const offer = { ...plain, tools: [READ, BASH], subagents: [reviewer], environment }

  it('becomes one line plus the facts of the turn, instead of the whole account again', () => {
    const digest = renderUnchangedReminder(offer)

    expect(digest).toContain('Unchanged since your last turn: 2 tools, 1 sub agent.')
    expect(digest).not.toContain('read (Read the contents')
    expect(digest).not.toContain(reviewer.id)
    // The container is still described: it is the part that moves.
    expect(digest).toContain('Environment: bash shell, network reachable')
  })

  it('is the same offer the previous turn was given, and the basis changes when the offer does', () => {
    const given = reminderBasis(offer)

    expect(reminderBasis({ ...offer, environment: { ...environment, bootedAt: NOW - 5_000 } })).toBe(given)
    expect(reminderBasis({ ...offer, tools: [READ] })).not.toBe(given)
    expect(reminderBasis({ ...offer, subagents: [] })).not.toBe(given)
    expect(reminderBasis({ ...offer, instructions: 'Be brief.' })).not.toBe(given)
  })

  it('records the basis on the turn entry so the next turn can compare', () => {
    const submission = turnSubmission('hello', 'the reminder', 'basis-1')

    expect(submission).toMatchObject({ entry: { data: { reminder: 'the reminder', basis: 'basis-1' } } })
    expect(basisOf((submission as { entry: { data: unknown } }).entry.data)).toBe('basis-1')
    expect(basisOf({ reminder: 'the reminder' })).toBeUndefined()
    expect(basisOf({ basis: '' })).toBeUndefined()
  })

  it('is not shortened when there is nothing of this turn to say', () => {
    expect(renderUnchangedReminder({ ...plain, tools: [READ] })).toBeUndefined()
  })

  it('still states the pinned block, because a compaction is what removes the turn that carried it', () => {
    const digest = renderUnchangedReminder({ ...offer, state: 'Rail: 51 V.\nDead end: Freerouting.' })

    expect(digest).toContain('Unchanged since your last turn')
    expect(digest).toContain('Pinned state (yours, from earlier turns):\nRail: 51 V.')
    // The pin alone is enough to say: a conversation with a block is never left without a reminder.
    expect(renderUnchangedReminder({ ...plain, state: 'Rail: 51 V.' })).toContain('Pinned state')
  })

  it('does not fold the pinned block into the basis, so a pin does not re-buy the whole account', () => {
    const given = reminderBasis(offer)

    expect(reminderBasis({ ...offer, state: 'Rail: 51 V.' })).toBe(given)
  })
})

describe('the repository instruction files', () => {
  const section =
    'Repository instructions, read from the project folder:\n\n--- /home/dev/workspace/x/AGENTS.md\nUse pnpm.'
  const offer = { ...plain, tools: [READ], repositoryInstructions: section }

  it('belongs to the stable half, so it is sent once and not again on the next turn', () => {
    const reminder = renderReminder(offer)

    expect(reminder).toContain('Use pnpm.')
    // The digest the next turn is built from carries it, which is what makes an unchanged file set cost one line.
    expect(reminderBasis(offer)).toContain('Use pnpm.')
    // A turn with nothing of its own to say is left with no reminder at all, which is the last line of the digest.
    expect(renderUnchangedReminder(offer) ?? '').not.toContain('Use pnpm.')
  })

  it('re-sends when the file changed, and survives a compaction because the basis no longer matches', () => {
    const edited = { ...offer, repositoryInstructions: `${section}\nPrefer small commits.` }
    const previous = { lastUserAt: NOW, basis: reminderBasis(offer), accountGone: false }

    // Nothing changed: one line, and the text stays in the turn that carried it.
    expect(offerReminder(offer, previous).reminder ?? '').not.toContain('Use pnpm.')
    // The file gained a rule: the full reminder, because the offer is not the one that turn was given.
    expect(offerReminder(edited, previous).reminder).toContain('Prefer small commits.')
    // A compaction removed the turn that carried it, so it goes out again even though the file did not change.
    expect(offerReminder(offer, { ...previous, accountGone: true }).reminder).toContain('Use pnpm.')
  })

  it('says nothing at all when the repository has no instruction files', () => {
    expect(renderReminder(plain) ?? '').not.toContain('Repository instructions')
    expect(renderReminder({ ...plain, repositoryInstructions: '   ' }) ?? '').not.toContain('Repository instructions')
  })
})

describe('restoredSince', () => {
  it('answers only when both the boot and the message are known, and only for a boot after it', () => {
    expect(restoredSince(NOW, NOW - 1_000)).toBe(true)
    expect(restoredSince(NOW - 60_000, NOW - 1_000)).toBe(false)
    // An unreadable /proc/uptime, or a log that never reached the message, is unknown — not a recreate and not "no".
    expect(restoredSince(null, NOW - 1_000)).toBeUndefined()
    expect(restoredSince(NOW, undefined)).toBeUndefined()
  })
})

describe('offerReminder', () => {
  const environment = {
    os: null,
    shell: 'bash',
    network: true,
    sudo: 'without password' as const,
    bootedAt: NOW,
    present: [],
    absent: [],
  }
  const offer = { ...plain, tools: [READ], subagents: [], now: NOW, environment }

  it('sends the full account on the turn that has no turn before it', () => {
    const { reminder, basis } = offerReminder(offer, undefined)

    expect(reminder).toContain('Tools: read (Read the contents of a file.)')
    expect(reminder).not.toContain('Unchanged since your last turn')
    expect(basis).toBe(reminderBasis(offer))
  })

  it('sends the digest when the offer is the one the turn before it was given', () => {
    const previous = { lastUserAt: NOW - 60_000, basis: reminderBasis(offer), accountGone: false }

    const { reminder } = offerReminder(offer, previous)

    expect(reminder).toContain('Unchanged since your last turn: 1 tool.')
    expect(reminder).not.toContain('read (Read the contents')
  })

  it('sends the full account again when the offer changed', () => {
    const previous = { lastUserAt: NOW - 60_000, basis: reminderBasis({ ...offer, tools: [READ, BASH] }), accountGone: false }

    expect(offerReminder(offer, previous).reminder).toContain('Tools: read (Read the contents of a file.)')
  })

  it('sends the full account again when the turn that carried it is no longer in the context', () => {
    const basis = reminderBasis(offer)

    // A compaction or a reset above that turn summarized it away: the digest would point at nothing.
    expect(offerReminder(offer, { lastUserAt: NOW - 60_000, basis, accountGone: true }).reminder)
      .toContain('Tools: read (Read the contents of a file.)')
    // And a scan that never reached the turn carrying it answers the same way.
    expect(offerReminder(offer, { lastUserAt: NOW - 60_000, basis: undefined, accountGone: false }).reminder)
      .toContain('Tools: read (Read the contents of a file.)')
  })

  it('says the container was recreated only when it booted after the person last spoke', () => {
    const boot = (bootedAt: number | null, lastUserAt: number | undefined): string | undefined =>
      offerReminder({ ...offer, environment: { ...environment, bootedAt } }, {
        lastUserAt,
        basis: 'another turn',
        accountGone: false,
      }).reminder

    expect(boot(NOW, NOW - 1_000)).toContain('Restored since your last message')
    expect(boot(NOW - 60_000, NOW - 1_000)).not.toContain('Restored since your last message')
    // Unknown on either side is not a recreate: an unreadable /proc/uptime must not accuse the container of one.
    expect(boot(null, NOW - 1_000)).not.toContain('Restored since your last message')
    expect(boot(NOW, undefined)).not.toContain('Restored since your last message')
  })
})

describe('two turns of the real thing', () => {
  it('sends the digest on the second turn, and the account again when the offer changed', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry: createRegistry() }, CONTEXT)
    try {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: { model: { provider: 'faux', modelId: 'parent' }, thinkingLevel: 'low' },
        },
        CONTEXT,
      )
      const userTexts: string[] = []
      const capture = (context: Parameters<FauxResponseFactory>[0]) => {
        // The request's own input is the last user message; earlier turns are history.
        const last = context.messages.findLast((message) => message.role === 'user')
        if (last?.role === 'user') {
          userTexts.push(typeof last.content === 'string'
            ? last.content
            : last.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n'))
        }

        return fauxAssistantMessage('done')
      }
      faux.setResponses([capture, capture, capture])
      // What `agent.ts` does per submission: resolve the offer, ask the log what the turn before left behind, submit.
      const turn = async (text: string, tools: readonly ReminderTool[]): Promise<void> => {
        const input = {
          instructions: '',
          tools,
          subagents: [],
          skills: [],
          // A project conversation: the container's facts are what the digest has to keep saying.
          environment: {
            os: null,
            shell: 'bash',
            network: true,
            sudo: 'without password' as const,
            bootedAt: Date.now(),
            present: [],
            absent: [],
          },
        }
        const previous = await readPreviousTurn((limit, cursor) =>
          conversation.entries({ order: 'descending' }, limit, cursor, CONTEXT))
        const offer = offerReminder(input, previous)
        await (await conversation.submit(turnSubmission(text, offer.reminder, offer.basis), CONTEXT)).wait(CONTEXT)
      }

      await turn('first', [READ])
      await turn('second', [READ])
      await turn('third', [READ, BASH])

      expect(userTexts).toHaveLength(3)
      expect(userTexts[0]).toContain('Tools: read (Read the contents of a file.)')
      // The offer did not change, so the second turn pays for one line instead of the whole account again.
      expect(userTexts[1]).toContain('Unchanged since your last turn: 1 tool.')
      expect(userTexts[1]).not.toContain('read (Read the contents')
      // A grant that arrived between two turns changes the offer, so the account goes out again.
      expect(userTexts[2]).toContain('Tools: read (Read the contents of a file.), bash')
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  }, 30_000)
})

describe('reminderOf', () => {
  it('reads only a non-empty string reminder off an entry data value', () => {
    expect(reminderOf({ reminder: 'text' })).toBe('text')
    expect(reminderOf({ reminder: '' })).toBeUndefined()
    expect(reminderOf({ reminder: 3 })).toBeUndefined()
    expect(reminderOf({ other: 'text' })).toBeUndefined()
    expect(reminderOf(null)).toBeUndefined()
    expect(reminderOf('text')).toBeUndefined()
    expect(reminderOf(undefined)).toBeUndefined()
  })
})

describe('the transcript keeps the reminder out of the user bubble', () => {
  it('shows only what the person typed and keeps the exact reminder beside it', () => {
    const reminder = 'Tools: read (Read the contents of a file.)'
    const messages = chatMessages([
      {
        id: 4,
        conversationId: 1,
        kind: 'cake.turn',
        data: { reminder },
        model: [{
          role: 'user',
          content: [
            { type: 'text', text: 'What does this repository do?' },
            { type: 'text', text: reminder },
          ],
          timestamp: 0,
        }],
      },
    ] as never)

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 4,
      role: 'user',
      text: 'What does this repository do?',
      blocks: [{ type: 'text', text: 'What does this repository do?' }],
      reminder,
    })
  })

  it('leaves an input that carried no reminder exactly as it was', () => {
    const messages = chatMessages([
      {
        id: 5,
        conversationId: 1,
        kind: 'pi.user',
        model: [{ role: 'user', content: 'just words', timestamp: 0 }],
      },
    ] as never)

    expect(messages[0]).toMatchObject({ id: 5, role: 'user', text: 'just words' })
    expect(messages[0]?.reminder).toBeUndefined()
  })
})

/** Two turns of a real harness: the second request is what this suite is about. */
describe('a turn carries the sub agents that exist when it starts', () => {
  it('names a sub agent assigned between two turns in the second request only', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }, { id: 'default' }, { id: 'other' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry: createRegistry() }, CONTEXT)
    try {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: { model: { provider: 'faux', modelId: 'parent' }, thinkingLevel: 'low' },
        },
        CONTEXT,
      )
      let callable: CallableSubagent[] = [reviewer]
      const turn = async (text: string): Promise<void> => {
        const reminder = renderReminder({ instructions: '', tools: [READ], subagents: callable, skills: [] })
        await (await conversation.submit(turnSubmission(text, reminder), CONTEXT)).wait(CONTEXT)
      }
      const userTexts: string[] = []
      const capture = (context: Parameters<FauxResponseFactory>[0]) => {
        // The request's own input is the last user message; earlier turns are history.
        const last = context.messages.findLast((message) => message.role === 'user')
        if (last?.role === 'user') {
          userTexts.push(typeof last.content === 'string'
            ? last.content
            : last.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n'))
        }

        return fauxAssistantMessage('done')
      }
      faux.setResponses([capture, capture])

      await turn('first')
      // The user assigns a second sub agent while the conversation is already going.
      callable = [reviewer, auditor]
      await turn('second')

      expect(userTexts).toHaveLength(2)
      expect(userTexts[0]).toContain('Reviewer')
      expect(userTexts[0]).not.toContain('Auditor')
      expect(userTexts[1]).toContain('Reviewer')
      expect(userTexts[1]).toContain('Auditor')
      expect(userTexts[1]).toContain('default model other; allowed models other')
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  }, 20_000)

  it('moves the instructions out of the system message on the turn that starts using the reminder', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const registry = createRegistry()
    const cake = createCakeExtension(async () => 'the global system prompt')
    registry.install(cake)
    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry }, CONTEXT)
    try {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          // An older conversation: its instructions were part of the system message when it was created.
          agent: {
            model: { provider: 'faux', modelId: 'parent' },
            thinkingLevel: 'low',
            extensions: [cake],
            tools: [],
            instructions: 'Never edit a file without asking.',
          },
        },
        CONTEXT,
      )
      const systemPrompts: string[] = []
      const userTexts: string[] = []
      const capture = (context: Parameters<FauxResponseFactory>[0]) => {
        systemPrompts.push(getCurrentSystemPrompt(context.messages))
        const last = context.messages.findLast((message) => message.role === 'user')
        if (last?.role === 'user') {
          userTexts.push(typeof last.content === 'string'
            ? last.content
            : last.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n'))
        }

        return fauxAssistantMessage('done')
      }
      faux.setResponses([capture, capture])
      const submit = async (text: string): Promise<void> => {
        const reminder = renderReminder({
          instructions: 'Never edit a file without asking.',
          tools: [READ],
          subagents: [],
          skills: [],
        })
        await (await conversation.submit(turnSubmission(text, reminder), CONTEXT)).wait(CONTEXT)
      }

      await submit('first')
      expect(systemPrompts[0]).toContain('Never edit a file without asking.')

      // What every submission now does: the append is the only thing left in the system message.
      await conversation.configure({ instructions: null }, CONTEXT)
      await submit('second')

      expect(systemPrompts[1]).toContain('the global system prompt')
      expect(systemPrompts[1]).not.toContain('Never edit a file without asking.')
      expect(userTexts[1]).toContain('Never edit a file without asking.')
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  }, 20_000)
})

describe('the conversation’s todo list', () => {
  const item = (overrides: Partial<TodoItem> & Pick<TodoItem, 'id' | 'title' | 'status'>): TodoItem => ({
    position: overrides.id,
    detail: '',
    checks: [],
    results: {},
    verifiedEntry: null,
    verifiedAt: null,
    delegationId: null,
    startedAt: null,
    finishedAt: null,
    outcome: '',
    ...overrides,
  })

  const todos: readonly TodoItem[] = [
    item({ id: 1, title: 'BOM', status: 'done' }),
    item({
      id: 2,
      title: 'Fix ERC wiring',
      status: 'in_progress',
      checks: [
        {
          kind: 'command',
          name: 'erc',
          command: 'kicad-cli pcb drc',
          expect: { kind: 'exit', code: 0 },
          timeoutSeconds: 60,
        },
      ],
      results: {
        erc: { passed: false, exitCode: 3, output: '0 unconnected', at: NOW - 120_000, durationMs: 1_000 },
      },
    }),
    item({ id: 3, title: 'Route the gate drivers', status: 'pending' }),
  ]

  it('rides in the turn half, so the offer does not change when the list does', () => {
    const reminder = renderReminder({ ...plain, tools: [READ], todos, now: NOW })

    expect(reminder).toContain('Todos: 1/3 done, 1 failing check')
    expect(reminder).toContain('> [in progress] Fix ERC wiring — erc FAILED (exit 3), 2m ago')
    expect(reminder).toContain('[pending] Route the gate drivers')
    expect(reminder).toContain('✓ 1 done: BOM')
    // The list is not part of the basis: an edit must not re-buy the tools and sub-agent account.
    expect(reminderBasis({ ...plain, tools: [READ], todos })).toBe(reminderBasis({ ...plain, tools: [READ] }))
  })

  it('is repeated in the shortened reminder, because a compaction removes the turn that carried it', () => {
    const digest = renderUnchangedReminder({ ...plain, tools: [READ], todos, now: NOW })

    expect(digest).toContain('Unchanged since your last turn')
    expect(digest).toContain('Todos: 1/3 done, 1 failing check')
  })

  it('shows a linked sub agent as counts only, never its items', () => {
    const reminder = renderReminder({
      ...plain,
      todos,
      todoLinks: new Map([[2, [{ name: 'Build', done: 2, total: 5 }]]]),
      now: NOW,
    })

    expect(reminder).toContain('sub agent Build: 2/5 done')
    expect(reminder).not.toContain('Route the gate drivers\n  ')
  })

  it('says nothing for an empty list, so a conversation that never uses todos is unchanged', () => {
    expect(renderReminder({ ...plain, tools: [READ], todos: [] })).not.toContain('Todos:')
    expect(renderUnchangedReminder({ ...plain, todos: [] })).toBeUndefined()
  })
})

describe('the repository’s checks', () => {
  const repo = parseRepoChecks(JSON.stringify({
    checks: {
      typecheck: { command: 'pnpm typecheck', expect: { kind: 'exit', code: 0 }, timeoutSeconds: 300 },
      lint: { command: 'pnpm lint', expect: { kind: 'exit', code: 0 } },
    },
  }))

  it('names them in the stable half, so an item can reference one instead of guessing a command', () => {
    const reminder = renderReminder({ ...plain, tools: [READ], repoChecks: repo })

    expect(reminder).toContain('Repo checks (.cake/checks.json): lint, typecheck')
    expect(reminder).toContain('{"use": "typecheck"}')
  })

  it('is part of the basis, so a changed file re-buys the offer the way a changed grant does', () => {
    const before = reminderBasis({ ...plain, tools: [READ], repoChecks: repo })
    const after = reminderBasis({
      ...plain,
      tools: [READ],
      repoChecks: parseRepoChecks(JSON.stringify({ checks: { lint: { command: 'pnpm lint', expect: { kind: 'exit', code: 0 } } } })),
    })

    expect(before).not.toBe(after)
    expect(reminderBasis({ ...plain, tools: [READ], repoChecks: repo })).toBe(before)
  })

  it('says a file cannot be used, so the model does not reference names that will fail at completion', () => {
    const reminder = renderReminder({
      ...plain,
      tools: [READ],
      repoChecks: { kind: 'invalid', problem: 'it is not JSON' },
    })

    expect(reminder).toContain('cannot be used — it is not JSON')
  })

  it('says nothing for a repository that declares nothing', () => {
    expect(renderReminder({ ...plain, tools: [READ], repoChecks: { kind: 'absent' } })).not.toContain('Repo checks')
  })
})
