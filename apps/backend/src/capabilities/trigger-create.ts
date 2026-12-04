import { defineExtension, defineTool } from '@earendil-works/pi-durable'

/** What the tool asked for, already flattened to the strings a trigger's `config` holds. */
export interface TriggerCreateArgs {
  readonly name: string
  readonly description?: string | undefined
  readonly kind: 'webhook' | 'schedule' | 'poll'
  readonly config: Readonly<Record<string, string>>
  readonly messageTemplate: string
  readonly target?: 'new' | 'append' | undefined
  readonly threadId?: string | null | undefined
  readonly enabled?: boolean | undefined
}

export interface TriggerCreatePort {
  /** Build the trigger in the conversation's project, with the agent that is running as its agent. */
  create(conversationId: number, args: TriggerCreateArgs): Promise<{ readonly id: string; readonly name: string }>
}

const parameters = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80, description: 'A short name the panel shows.' },
    description: { type: 'string', maxLength: 500 },
    kind: {
      type: 'string',
      enum: ['webhook', 'schedule', 'poll'],
      description: 'schedule fires on a cron expression; poll watches a GitHub repository\'s newest release; a webhook '
        + 'fires when something posts to its URL with its secret.',
    },
    message: {
      type: 'string',
      maxLength: 8000,
      description: 'The message the trigger hands an agent when it fires. Use {{field}} for the event: {{title}}, '
        + '{{url}}, {{repo}}, {{action}} and {{payload}} for a webhook; {{tag}}, {{name}}, {{body}} for a release poll; '
        + '{{project}} and {{folder}} for a schedule.',
    },
    cron: { type: 'string', maxLength: 120, description: 'A schedule only: five fields, `minute hour day month weekday`.' },
    timezone: { type: 'string', maxLength: 60, description: 'A schedule only: an IANA zone such as Europe/Berlin.' },
    repo: { type: 'string', maxLength: 140, description: 'A poll only: `owner/name` of a GitHub repository.' },
    intervalMinutes: {
      type: 'integer',
      minimum: 5,
      maximum: 1440,
      description: 'A poll only: how often to look, in minutes.',
    },
    target: {
      type: 'string',
      enum: ['new', 'append'],
      description: '`new` opens a conversation per fire; `append` adds to an existing one, which needs `threadId`.',
    },
    threadId: { type: 'string', description: 'The conversation an `append` trigger writes into.' },
    enabled: { type: 'boolean', description: 'Arm it now, or leave it off until a person turns it on.' },
  },
  required: ['name', 'kind', 'message'],
  additionalProperties: false,
} as const

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/** The `config` a kind needs, from the flat arguments the model sends. */
const configOf = (args: Readonly<Record<string, unknown>>): Readonly<Record<string, string>> => {
  if (args['kind'] === 'schedule') {
    return { cron: text(args['cron']) ?? '', tz: text(args['timezone']) ?? 'UTC' }
  }
  if (args['kind'] === 'poll') {
    const interval = args['intervalMinutes']

    return {
      source: 'github-releases',
      repo: text(args['repo']) ?? '',
      ...(typeof interval === 'number' ? { intervalMinutes: String(interval) } : {}),
    }
  }

  return {}
}

/**
 * `trigger_create`: an agent builds work that outlives the run that made it.
 *
 * It goes through the approval gate like every other tool, and an install's default policy asks first — a trigger keeps
 * firing after the conversation that created it is closed, which is exactly the kind of act that should not happen
 * because a model decided to tidy the week up.
 */
export const createTriggerCreateExtension = (options: { readonly triggers: TriggerCreatePort }) =>
  defineExtension({
    name: 'triggers',
    tools: [
      defineTool({
        name: 'trigger_create',
        description: 'Create a trigger: work Cake runs later without a person, either on a cron schedule, by polling a '
          + 'GitHub repository for a new release, or when a webhook posts to it. The trigger uses this conversation\'s '
          + 'project and this agent, and each fire either opens a new conversation or appends to one. It stays disabled '
          + 'until someone enables it, unless `enabled` is set.',
        parameters,
        async execute(args, api) {
          const input = args as Readonly<Record<string, unknown>>
          const kind = input['kind'] === 'schedule' || input['kind'] === 'poll' ? input['kind'] : 'webhook'
          const created = await options.triggers.create(api.conversationId, {
            name: text(input['name']) ?? '',
            ...(text(input['description']) === undefined ? {} : { description: text(input['description']) }),
            kind,
            config: configOf(input),
            messageTemplate: text(input['message']) ?? '',
            ...(input['target'] === 'append' ? { target: 'append' as const } : {}),
            threadId: text(input['threadId']) ?? null,
            enabled: input['enabled'] === true,
          })

          return {
            output: [{
              type: 'text' as const,
              text: `Created the trigger "${created.name}" (${created.id}). It appears in the Triggers tab, where it can be`
                + ` enabled, edited or removed.`,
            }],
          }
        },
      }),
    ],
  })
