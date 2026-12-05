import type { InputEntry, InputSubmissionDraft } from '@earendil-works/pi-durable'

import type { EnvironmentCapabilities } from '../environments/capabilities.js'
import type { RepoChecks } from '../capabilities/repo-checks.js'
import { repoChecksLine } from '../capabilities/repo-checks.js'
import type { PromptValues } from '../prompts/compose.js'
import { render } from '../prompts/compose.js'
import { fragment } from '../prompts/registry.js'
import type { CallableSubagent } from '../subagents/subagent-repository.js'
import type { TodoItem } from '../threads/conversation-todos.js'
import type { TodoLinkSummary } from '../threads/todo-render.js'
import { renderTodoSection } from '../threads/todo-render.js'

/**
 * The reminder's fixed text, from the registry: every label and block here is a fragment with slots the caller fills
 * from the rows it read, so a sentence never lives in the code that assembles the reminder.
 */
const text = (id: string, values?: PromptValues): string => render(fragment(id), values)

/** The entry kind a user input carrying a reminder is placed as, so the transcript can split the two apart again. */
export const TURN_INPUT_KIND = 'cake.turn'

/** A tool this turn offers, reduced to the one line the reminder can afford. */
export interface ReminderTool {
  readonly name: string
  readonly description: string
}

/** A skill the agent is granted: the reminder names it, and the body behind the name is what the `skill` tool loads. */
export interface ReminderSkill {
  readonly name: string
  readonly description: string
}

export interface TurnReminderInput {
  readonly instructions: string
  readonly tools: readonly ReminderTool[]
  /** Live sub agents this agent may call with `delegate`; empty for a sub agent, which cannot delegate. */
  readonly subagents: readonly CallableSubagent[]
  readonly skills: readonly ReminderSkill[]
  /** What the workspace container can do, when it has one; absent for General and for a conversation without a thread. */
  readonly environment?: EnvironmentCapabilities | undefined
  /** Whether the container booted after the last message: a recreate, which dropped everything installed in `/usr`. */
  readonly environmentRestored?: boolean | undefined
  /**
   * One line about what changed in the tree since the last reminder, read from the snapshot store. Absent when
   * nothing did, when the conversation has no container, or when the store could not be read.
   */
  readonly snapshot?: string | undefined
  /** The block the agent pinned for this conversation; absent when it has pinned nothing. */
  readonly state?: string | undefined
  /** The conversation's own task list; absent when it has none. */
  readonly todos?: readonly TodoItem[] | undefined
  /** The checks the repository declares in `.cake/checks.json`, which an item may reference by name. */
  readonly repoChecks?: RepoChecks | undefined
  /**
   * The repository's own instruction files, as `projects/instructions.ts` renders them. It belongs to the stable half:
   * an unchanged file set costs one line through the basis digest, an edited one re-sends, and a compaction — which
   * drops the turn that carried the text — sends the full reminder again. Absent when there is nothing to read.
   */
  readonly repositoryInstructions?: string | undefined
  /** How far each linked sub agent got, by parent item id: counts only, never the child's items. */
  readonly todoLinks?: ReadonlyMap<number, readonly TodoLinkSummary[]> | undefined
  /** The clock relative facts are rendered with; the wall clock of the turn when the caller has none of its own. */
  readonly now?: number | undefined
}

/** What the turn before this one left behind, as the conversation's log answers it (see `previous-turn.ts`). */
export interface PreviousTurn {
  /** When the person last spoke; undefined when the scan never reached their message. */
  readonly lastUserAt: number | undefined
  /** The offer that turn was given; undefined when it is no longer in the log the scan read. */
  readonly basis: string | undefined
  /** A compaction or a reset landed above it: the model's context no longer holds the account that turn carried. */
  readonly accountGone: boolean
  /** The snapshot store commit that reminder's change summary ended at, when it had one. */
  readonly snapshotBase?: string | undefined
}

/** How many tools the environment line names on each side before it stops: a list, not an inventory. */
const ENVIRONMENT_TOOL_LIMIT = 8

const environmentList = (tools: readonly string[]): string =>
  tools.length <= ENVIRONMENT_TOOL_LIMIT
    ? tools.join(', ')
    : `${tools.slice(0, ENVIRONMENT_TOOL_LIMIT).join(', ')} and ${String(tools.length - ENVIRONMENT_TOOL_LIMIT)} more`

/** "45s", "12m", "3h 05m": how long the container has been up, short enough to sit in a sentence. */
const uptimeLabel = (seconds: number): string => {
  if (seconds < 60) return `${String(Math.max(0, Math.round(seconds)))}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m`

  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60).padStart(2, '0')}m`
}

/**
 * The container's own account of itself. The agent otherwise learns these by failing — an unreachable network, a `sudo`
 * that silently needs a password, a toolchain someone thought was installed — and each wrong guess costs a turn.
 *
 * The boot instant is what keeps the uptime honest: the manifest is cached, so a duration measured at the probe would
 * already be a minute short when a cached snapshot is rendered.
 */
const environmentSection = (environment: EnvironmentCapabilities, restored: boolean, now: number): string => {
  const uptime = environment.bootedAt === null ? null : (now - environment.bootedAt) / 1000
  const facts = [
    environment.os === null ? null : environment.os,
    `${environment.shell} shell`,
    environment.network === null ? null : environment.network ? 'network reachable' : 'no network',
    environment.sudo === 'unavailable' ? null : `sudo ${environment.sudo}`,
    uptime === null ? null : `up ${uptimeLabel(uptime)}`,
  ].filter((fact): fact is string => fact !== null)
  const lines = [text('offer.environment', { facts: facts.join(', ') })]
  if (environment.present.length > 0) {
    lines.push(text('offer.environment.present', { present: environmentList(environment.present) }))
  }
  if (environment.absent.length > 0) {
    lines.push(text('offer.environment.absent', { absent: environmentList(environment.absent) }))
  }
  if (restored) lines.push(text('offer.environment.restored'))
  lines.push(text('offer.environment.persistence'))

  return lines.join('\n')
}

/** How much of a tool's description the reminder keeps before it is an essay rather than a purpose. */
const PURPOSE_LIMIT = 80

/** The first sentence of a tool's registered description, on one line and short enough to read at a glance. */
export const toolPurpose = (description: string): string => {
  const text = description.replace(/\s+/g, ' ').trim()
  const end = text.indexOf('. ')
  const sentence = end === -1 ? text : text.slice(0, end + 1)
  if (sentence.length <= PURPOSE_LIMIT) return sentence

  return `${sentence.slice(0, PURPOSE_LIMIT - 1).trimEnd()}…`
}

const heading = text('contract.reminder-heading')

const toolLine = (tool: ReminderTool): string =>
  text('offer.tool', { name: tool.name, purpose: toolPurpose(tool.description) })

const subagentLine = (subagent: CallableSubagent): string =>
  text('offer.subagent', {
    name: subagent.name,
    id: subagent.id,
    purpose: subagent.description.trim() === '' ? '' : `: ${subagent.description.trim()}`,
    model: subagent.modelId,
    models: subagent.allowedModels.join(', '),
  })

const skillLine = (skill: ReminderSkill): string =>
  skill.description.trim() === ''
    ? text('offer.skill', { name: skill.name })
    : text('offer.skill.described', { name: skill.name, description: skill.description.trim() })

/**
 * The reminder that follows every user message: the agent's instructions, then a compact account of what it can use in
 * this turn. It is rebuilt from live rows on each submission rather than baked into the system message, so a sub agent
 * assigned, a tool granted or a skill added between two turns is named from the turn that sees it. Tool schemas still
 * travel as tools; the reminder only names them, which keeps it to a couple of hundred tokens.
 *
 * `undefined` when there is nothing to say, which is the one case where the model gets the plain user message.
 */
export const renderReminder = (input: TurnReminderInput): string | undefined => {
  const sections = [...stableSections(input), ...stateSections(input), ...turnSections(input, clockOf(input))]
  if (sections.length === 0) return undefined

  return [heading, ...sections].join('\n\n')
}

/** The clock a reminder is rendered against: the caller's, so a test is not at the mercy of the wall clock. */
const clockOf = (input: TurnReminderInput): number => input.now ?? Date.now()

/**
 * The account that only changes when the agent's offer does: its instructions, tools, sub agents and skills. It is what a
 * turn compares against the turn before it, so an unchanged offer costs one line instead of a few hundred tokens.
 */
const stableSections = (input: TurnReminderInput): string[] => {
  const instructions = input.instructions.trim()
  const sections: string[] = []

  if (instructions !== '') sections.push(text('offer.instructions', { instructions }))
  if (input.tools.length > 0) sections.push(text('offer.tools', { tools: input.tools.map(toolLine).join(', ') }))
  if (input.subagents.length > 0) {
    sections.push(text('offer.subagents', { subagents: input.subagents.map(subagentLine).join('\n') }))
  }
  if (input.skills.length > 0) sections.push(text('offer.skills', { skills: input.skills.map(skillLine).join(', ') }))
  // The repository's own checks: what an item may name instead of spelling a command out. Stable, because a changed file
  // changes the offer the same way a changed tool grant does.
  const repoChecks = input.repoChecks === undefined ? undefined : repoChecksLine(input.repoChecks)
  if (repoChecks !== undefined) sections.push(repoChecks)
  const repository = input.repositoryInstructions?.trim() ?? ''
  if (repository !== '') sections.push(repository)

  return sections
}

/**
 * What is true of this turn and no other: what the tree became since the last reminder, the container's state, and
 * whether it was recreated since the last message. Always sent, because it is the part that moves.
 */
const turnSections = (input: TurnReminderInput, now: number): string[] => [
  ...(input.snapshot === undefined ? [] : [input.snapshot]),
  ...(input.environment === undefined
    ? []
    : [environmentSection(input.environment, input.environmentRestored === true, now)]),
  ...todoSections(input, now),
]

/**
 * The conversation's task list. It belongs to the turn half, not the stable half: it changes constantly, and folding it
 * into the basis would re-buy the whole tools and sub-agent account on every edit. A child with an empty list gets no
 * section, so a conversation that never uses todos reads exactly as it did before.
 */
const todoSections = (input: TurnReminderInput, now: number): string[] => {
  const rendered = input.todos === undefined
    ? undefined
    : renderTodoSection(input.todos, { now, ...(input.todoLinks === undefined ? {} : { links: input.todoLinks }) })

  return rendered === undefined ? [] : [rendered]
}

/**
 * The block the conversation pinned for itself. It belongs to neither half: the agent writes it mid-conversation, so
 * folding it into the basis would re-buy the whole account on every pin, and it is stated in the shortened reminder too,
 * because a compaction can summarize the turn that carried it — the one loss the pin exists to survive.
 */
const stateSections = (input: TurnReminderInput): string[] =>
  input.state === undefined ? [] : [text('memory.pinned', { state: input.state })]

/** The text a turn compares to decide whether the offer changed: the stable sections, without the heading. */
export const reminderBasis = (input: TurnReminderInput): string => stableSections(input).join('\n\n')

/**
 * The same reminder when nothing it names has changed: one line saying so, then the facts of this turn. The full account
 * is still in the conversation, in the turn that carried it, so repeating it would only re-buy tokens the provider has
 * already charged for. The pinned state is not part of the offer, so it is repeated here: the pin has to outlive a
 * compaction, and the compaction is exactly what removes the turn that carried it.
 */
export const renderUnchangedReminder = (input: TurnReminderInput): string | undefined => {
  const sections = [...stateSections(input), ...turnSections(input, clockOf(input))]
  if (sections.length === 0) return undefined
  const counts = [
    `${String(input.tools.length)} ${input.tools.length === 1 ? 'tool' : 'tools'}`,
    ...(input.subagents.length === 0
      ? []
      : [`${String(input.subagents.length)} ${input.subagents.length === 1 ? 'sub agent' : 'sub agents'}`]),
  ]

  return [heading, text('offer.unchanged', { counts: counts.join(', ') }), ...sections].join('\n\n')
}

/**
 * The submission durable admits for one user turn. The reminder is a second content block of the same user message, so
 * the model reads it after the words it belongs to and the transcript can show it as its own row; the entry's data
 * records the exact text, which is what makes that split unambiguous.
 *
 * A message that arrives while a run is working is not this: it is a steer, which carries the words alone — see
 * `steering.ts`.
 */
export const turnSubmission = (
  text: string,
  reminder: string | undefined,
  basis?: string,
  snapshot?: string,
  /** Who the turn came from, when it was not the person: a fired trigger, which the transcript names beside the text. */
  from?: InputEntry,
): InputSubmissionDraft => {
  if (reminder === undefined) {
    return from === undefined ? { type: 'input', content: text } : { type: 'input', content: text, entry: from }
  }

  // The caller's data is whatever it recorded about the message; only an object can be merged with the reminder's.
  const carried = typeof from?.data === 'object' && from.data !== null && !Array.isArray(from.data) ? from.data : {}

  return {
    type: 'input',
    content: [
      { type: 'text', text },
      { type: 'text', text: reminder },
    ],
    entry: {
      kind: from?.kind ?? TURN_INPUT_KIND,
      data: {
        ...carried,
        reminder,
        ...(basis === undefined ? {} : { basis }),
        ...(snapshot === undefined ? {} : { snapshot }),
      },
    },
  }
}

/** The offer a turn was given, as recorded on its entry, so the next turn can tell whether anything changed. */
export const basisOf = (data: unknown): string | undefined => {
  if (typeof data !== 'object' || data === null || Array.isArray(data) || !('basis' in data)) return undefined

  return typeof data.basis === 'string' && data.basis !== '' ? data.basis : undefined
}

/** Snapshot store commit a reminder's change summary was computed from, so the next one starts there. */
export const snapshotBaseOf = (data: unknown): string | undefined => {
  if (typeof data !== 'object' || data === null || Array.isArray(data) || !('snapshot' in data)) return undefined

  return typeof data.snapshot === 'string' && data.snapshot !== '' ? data.snapshot : undefined
}

/** The reminder recorded with a user input, if it carried one. */
export const reminderOf = (data: unknown): string | undefined => {
  if (typeof data !== 'object' || data === null || Array.isArray(data) || !('reminder' in data)) return undefined

  return typeof data.reminder === 'string' && data.reminder !== '' ? data.reminder : undefined
}

/**
 * The reminder one turn is given, and the offer text the next turn compares against. Everything that decides its shape
 * is here rather than in `agent.ts`, so the two turns a person actually sees can be replayed in a test.
 *
 * A turn whose offer did not change gets one line instead of the whole account again — but only while the account is
 * still in the context the model reads. A compaction, a reset, or a log the scan never reached means the full reminder
 * goes out again: a digest that points at a turn the context no longer holds is worse than no digest at all.
 */
export const offerReminder = (
  input: TurnReminderInput,
  previous: PreviousTurn | undefined,
): { readonly reminder: string | undefined; readonly basis: string } => {
  const basis = reminderBasis(input)
  const restored = restoredSince(input.environment?.bootedAt ?? null, previous?.lastUserAt)
  const facts = { ...input, environmentRestored: restored }
  const unchanged = previous !== undefined && previous.basis === basis && !previous.accountGone

  return { basis, reminder: unchanged ? renderUnchangedReminder(facts) : renderReminder(facts) }
}

/**
 * Whether the container booted after the person last spoke: only `/home/dev` survives a recreate, so a boot after their
 * message means everything they installed is gone. Undefined when either side is unknown — saying nothing is the honest
 * answer, where a guess sends the agent looking for a recreate that did not happen.
 *
 * The boot instant is absolute and the message's timestamp is the harness clock, both epoch ms, so this comparison is
 * the one place the cached manifest's age cannot make it wrong (see `createCapabilityManifests`).
 */
export const restoredSince = (bootedAt: number | null, lastUserAt: number | undefined): boolean | undefined =>
  bootedAt === null || lastUserAt === undefined ? undefined : bootedAt > lastUserAt
