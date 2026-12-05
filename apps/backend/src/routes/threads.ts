import type { FastifyPluginAsync } from 'fastify'

import type { Agent, StopWatch, ThreadUpdate } from '../agent.js'
import { THINKING_LEVELS } from '../agents/agent-repository.js'
import { PERMISSION_MODES } from '../approvals/permission-mode.js'
import type { PermissionMode } from '../approvals/permission-mode.js'
import type { RunSettingsPatch } from '../agents/run-settings.js'
import { AppError } from '../errors.js'
import { cakeEvents } from '../events/bus.js'
import type { ChatThread } from '../threads/thread-repository.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

// Thread ids are uuid columns; validating the shape here keeps a malformed id a 400 instead of a driver cast error.
const threadIdParams = {
  type: 'object',
  properties: { threadId: { type: 'string', pattern: uuid } },
  required: ['threadId'],
  additionalProperties: false,
} as const

const toolCallParams = {
  type: 'object',
  properties: { threadId: { type: 'string', pattern: uuid }, callId: { type: 'string', minLength: 1 } },
  required: ['threadId', 'callId'],
  additionalProperties: false,
} as const

const todoItemParams = {
  type: 'object',
  properties: { threadId: { type: 'string', pattern: uuid }, itemId: { type: 'integer', minimum: 1 } },
  required: ['threadId', 'itemId'],
  additionalProperties: false,
} as const

const threadListQuery = {
  type: 'object',
  properties: {
    projectId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
    archived: { type: 'string', enum: ['true', 'false'] },
  },
  additionalProperties: false,
} as const

const snapshotParams = {
  type: 'object',
  properties: { threadId: { type: 'string', pattern: uuid }, turn: { type: 'integer', minimum: 1 } },
  required: ['threadId', 'turn'],
  additionalProperties: false,
} as const

const snapshotEntrySchema = {
  type: 'object',
  properties: {
    sha: { type: 'string' },
    turn: { type: 'integer' },
    at: { type: 'string' },
    answer: { type: ['integer', 'null'] },
    diff: {
      type: 'object',
      properties: { changed: { type: 'integer' }, added: { type: 'integer' }, deleted: { type: 'integer' } },
      required: ['changed', 'added', 'deleted'],
    },
  },
  required: ['sha', 'turn', 'at', 'answer', 'diff'],
} as const

const snapshotListSchema = {
  type: 'object',
  properties: { snapshots: { type: 'array', items: snapshotEntrySchema } },
  required: ['snapshots'],
} as const

const restoreBody = {
  type: 'object',
  properties: { paths: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 500 } },
  additionalProperties: false,
} as const

const restoreResultSchema = {
  type: 'object',
  properties: {
    files: { type: 'integer' },
    sha: { type: 'string' },
    undo: { type: ['integer', 'null'] },
  },
  required: ['files', 'sha', 'undo'],
} as const

const snapshotDiffSchema = {
  type: 'object',
  properties: {
    turn: { type: 'integer' },
    sha: { type: 'string' },
    base: { type: ['string', 'null'] },
    truncated: { type: 'boolean' },
    files: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          status: { type: 'string', enum: ['added', 'deleted', 'modified'] },
          added: { type: 'integer' },
          deleted: { type: 'integer' },
          binary: { type: 'boolean' },
          hunks: {
            type: 'array',
            items: {
              type: 'object',
              properties: { header: { type: 'string' }, lines: { type: 'array', items: { type: 'string' } } },
              required: ['header', 'lines'],
            },
          },
        },
        required: ['path', 'status', 'added', 'deleted', 'binary', 'hunks'],
      },
    },
  },
  required: ['turn', 'sha', 'base', 'truncated', 'files'],
} as const

// One path, or one hunk of it: the patch itself is rebuilt from the store, so nothing a client sends is applied.
const revertBody = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 1024 },
    hunk: { type: 'integer', minimum: 0 },
  },
  required: ['path'],
  additionalProperties: false,
} as const

const revertResultSchema = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    hunk: { type: ['integer', 'null'] },
    undo: { type: ['integer', 'null'] },
  },
  required: ['path', 'hunk', 'undo'],
} as const

const overrideProperties = {
  modelId: { anyOf: [{ type: 'string', minLength: 1, maxLength: 200 }, { type: 'null' }] },
  thinkingLevel: { anyOf: [{ type: 'string', enum: [...THINKING_LEVELS] }, { type: 'null' }] },
} as const

const overridesSchema = {
  type: 'object',
  properties: overrideProperties,
  required: ['modelId', 'thinkingLevel'],
  additionalProperties: false,
} as const

const threadProperties = {
  id: { type: 'string' },
  title: { type: ['string', 'null'] },
  titleSource: { type: 'string', enum: ['user', 'auto'] },
  agentId: { type: 'string' },
  projectId: { type: ['string', 'null'] },
  areaId: { type: ['string', 'null'] },
  environmentId: { type: ['string', 'null'] },
  permissionMode: { type: 'string', enum: [...PERMISSION_MODES] },
  overrides: overridesSchema,
  archivedAt: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

const threadRequired = [
  'id',
  'title',
  'titleSource',
  'agentId',
  'projectId',
  'areaId',
  'environmentId',
  'permissionMode',
  'overrides',
  'archivedAt',
  'createdAt',
  'updatedAt',
] as const

const threadSchema = {
  type: 'object',
  properties: threadProperties,
  required: threadRequired,
} as const

// A switch answers the thread it changed plus what it had to drop, so the client never has to guess why a setting moved.
const agentSwitchSchema = {
  type: 'object',
  properties: {
    ...threadProperties,
    clearedOverrides: {
      type: 'array',
      items: { type: 'string', enum: ['modelId', 'thinkingLevel'] },
    },
  },
  required: [...threadRequired, 'clearedOverrides'],
} as const

const threadListSchema = {
  type: 'object',
  properties: { threads: { type: 'array', items: threadSchema } },
  required: ['threads'],
} as const

const createThreadBody = {
  type: 'object',
  properties: {
    title: { type: ['string', 'null'], minLength: 1 },
    agentId: { type: 'string', pattern: uuid },
    projectId: { type: 'string', pattern: uuid },
    areaId: { type: 'string', pattern: uuid },
    environmentId: { type: 'string', pattern: uuid },
  },
  additionalProperties: false,
} as const

const renameThreadBody = {
  type: 'object',
  properties: { title: { type: ['string', 'null'], minLength: 1 } },
  required: ['title'],
  additionalProperties: false,
} as const

const runSettingsBody = {
  type: 'object',
  properties: overrideProperties,
  additionalProperties: false,
} as const

const switchAgentBody = {
  type: 'object',
  properties: { agentId: { type: 'string', pattern: uuid } },
  required: ['agentId'],
  additionalProperties: false,
} as const

const permissionModeBody = {
  type: 'object',
  properties: { mode: { type: 'string', enum: [...PERMISSION_MODES] } },
  required: ['mode'],
  additionalProperties: false,
} as const

// A switch answers the thread it changed plus what it let through, so the client can say so without guessing.
const permissionModeSchema = {
  type: 'object',
  properties: {
    ...threadProperties,
    autoApproved: { type: 'integer' },
  },
  required: [...threadRequired, 'autoApproved'],
} as const

const textBlockSchema = {
  type: 'object',
  properties: { type: { type: 'string', const: 'text' }, text: { type: 'string' } },
  required: ['type', 'text'],
  additionalProperties: false,
} as const

const thinkingBlockSchema = {
  type: 'object',
  properties: {
    type: { type: 'string', const: 'thinking' },
    text: { type: 'string' },
    redacted: { type: 'boolean' },
  },
  required: ['type', 'text', 'redacted'],
  additionalProperties: false,
} as const

const toolCallBlockSchema = {
  type: 'object',
  properties: {
    type: { type: 'string', const: 'toolCall' },
    callId: { type: 'string' },
    name: { type: 'string' },
    arguments: { type: 'string' },
  },
  required: ['type', 'callId', 'name', 'arguments'],
  additionalProperties: false,
} as const

const contextSectionSchema = {
  type: 'object',
  properties: { key: { type: 'string' }, text: { type: ['string', 'null'] } },
  required: ['key', 'text'],
  additionalProperties: false,
} as const

const messageSchema = {
  type: 'object',
  properties: {
    id: { type: 'number' },
    role: {
      type: 'string',
      enum: ['user', 'assistant', 'compaction', 'reset', 'context', 'switch', 'job', 'check', 'approval', 'permission'],
    },
    text: { type: 'string' },
    blocks: {
      type: 'array',
      items: { oneOf: [textBlockSchema, thinkingBlockSchema, toolCallBlockSchema] },
    },
    stopReason: { type: ['string', 'null'] },
    errorMessage: { type: ['string', 'null'] },
    reason: { type: ['string', 'null'] },
    reminder: { type: 'string' },
    // What the answer cost, from the usage its own message carries. Absent on every line but an assistant one.
    spend: {
      type: 'object',
      properties: {
        input: { type: 'integer' },
        output: { type: 'integer' },
        billedTokens: { type: 'integer' },
        costUsd: { type: ['number', 'null'] },
      },
      required: ['input', 'output', 'billedTokens', 'costUsd'],
    },
    sections: { type: 'array', items: contextSectionSchema },
    toolsAdded: { type: 'array', items: { type: 'string' } },
    toolsRemoved: { type: 'array', items: { type: 'string' } },
    job: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        tool: { type: 'string' },
        label: { type: 'string' },
        failed: { type: 'boolean' },
      },
      required: ['id', 'tool', 'label', 'failed'],
    },
    check: {
      type: 'object',
      properties: {
        itemId: { type: 'number' },
        title: { type: 'string' },
        passed: { type: 'boolean' },
        checks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              passed: { type: 'boolean' },
              exitCode: { type: ['integer', 'null'] },
            },
            required: ['name', 'passed', 'exitCode'],
          },
        },
      },
      required: ['itemId', 'title', 'passed', 'checks'],
    },
  },
  required: ['id', 'role', 'text', 'blocks', 'stopReason', 'errorMessage', 'reason'],
} as const

const messageListSchema = {
  type: 'object',
  properties: {
    messages: { type: 'array', items: messageSchema },
    nextCursor: { type: ['string', 'null'] },
  },
  required: ['messages', 'nextCursor'],
} as const

const toolCallDetailsSchema = {
  type: 'object',
  properties: {
    arguments: { type: ['string', 'null'] },
    result: { type: ['string', 'null'] },
  },
  required: ['arguments', 'result'],
} as const

const contextCategorySchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['messages', 'systemPrompt', 'systemTools'] },
    tokens: { type: 'integer' },
  },
  required: ['kind', 'tokens'],
} as const

const contextUsageSchema = {
  type: 'object',
  properties: {
    provider: { type: ['string', 'null'] },
    modelId: { type: ['string', 'null'] },
    contextWindow: { type: ['integer', 'null'] },
    used: { type: 'integer' },
    remaining: { type: ['integer', 'null'] },
    categories: { type: 'array', items: contextCategorySchema },
  },
  required: ['provider', 'modelId', 'contextWindow', 'used', 'remaining', 'categories'],
} as const

const insightsContextSchema = {
  type: 'object',
  properties: {
    tokens: { type: 'integer' },
    window: { type: ['integer', 'null'] },
    share: { type: ['number', 'null'] },
    compactionThreshold: { type: ['integer', 'null'] },
    compactionShare: { type: ['number', 'null'] },
    prompt: {
      type: 'object',
      properties: { system: { type: 'integer' }, tools: { type: 'integer' }, reminders: { type: 'integer' } },
      required: ['system', 'tools', 'reminders'],
    },
    contributions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          label: { type: 'string' },
          tokens: { type: 'integer' },
          share: { type: 'number' },
        },
        required: ['name', 'label', 'tokens', 'share'],
      },
    },
  },
  required: ['tokens', 'window', 'share', 'compactionThreshold', 'compactionShare', 'prompt', 'contributions'],
} as const

const insightsCallSchema = {
  type: 'object',
  properties: {
    laneId: { type: 'string' },
    lane: { type: 'string' },
    index: { type: 'integer' },
    at: { type: 'integer' },
    provider: { type: 'string' },
    model: { type: 'string' },
    input: { type: 'integer' },
    output: { type: 'integer' },
    cacheRead: { type: 'integer' },
    cacheWrite: { type: 'integer' },
    cost: { type: 'number' },
    contextTokens: { type: 'integer' },
    window: { type: ['integer', 'null'] },
    share: { type: ['number', 'null'] },
  },
  required: [
    'laneId',
    'lane',
    'index',
    'at',
    'provider',
    'model',
    'input',
    'output',
    'cacheRead',
    'cacheWrite',
    'cost',
    'contextTokens',
    'window',
    'share',
  ],
} as const

const insightsSegmentSchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['model', 'tool'] },
    category: { type: 'string', enum: ['model', 'shell', 'edit', 'read', 'web', 'mcp', 'other'] },
    name: { type: 'string' },
    start: { type: 'integer' },
    end: { type: 'integer' },
  },
  required: ['kind', 'category', 'name', 'start', 'end'],
} as const

const spendProperties = {
  calls: { type: 'integer' },
  input: { type: 'integer' },
  output: { type: 'integer' },
  cacheRead: { type: 'integer' },
  cacheWrite: { type: 'integer' },
  cost: { type: 'number' },
} as const

const insightsSchema = {
  type: 'object',
  properties: {
    context: { anyOf: [insightsContextSchema, { type: 'null' }] },
    totals: {
      type: 'object',
      properties: { ...spendProperties, cacheHitRate: { type: ['number', 'null'] } },
      required: ['calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'cost', 'cacheHitRate'],
    },
    calls: { type: 'array', items: insightsCallSchema },
    compactions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { at: { type: 'integer' }, reason: { type: ['string', 'null'] } },
        required: ['at', 'reason'],
      },
    },
    lanes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          kind: { type: 'string', enum: ['main', 'subagent'] },
          status: { type: ['string', 'null'], enum: ['running', 'done', 'failed', null] },
          segments: { type: 'array', items: insightsSegmentSchema },
        },
        required: ['id', 'name', 'kind', 'status', 'segments'],
      },
    },
    models: {
      type: 'array',
      items: {
        type: 'object',
        properties: { provider: { type: 'string' }, model: { type: 'string' }, ...spendProperties },
        required: ['provider', 'model', 'calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'cost'],
      },
    },
    agents: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          kind: { type: 'string', enum: ['main', 'subagent'] },
          ...spendProperties,
        },
        required: ['id', 'name', 'kind', 'calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'cost'],
      },
    },
    tools: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          category: { type: 'string', enum: ['shell', 'edit', 'read', 'web', 'mcp', 'other'] },
          totalMs: { type: 'integer' },
          calls: { type: 'integer' },
          averageMs: { type: 'integer' },
        },
        required: ['name', 'category', 'totalMs', 'calls', 'averageMs'],
      },
    },
    truncated: { type: 'boolean' },
  },
  required: ['context', 'totals', 'calls', 'compactions', 'lanes', 'models', 'agents', 'tools', 'truncated'],
} as const

const submissionSchema = {
  type: 'object',
  properties: { submissionId: { type: 'string' } },
  required: ['submissionId'],
} as const

const stopSchema = {
  type: 'object',
  properties: { stopped: { type: 'boolean' } },
  required: ['stopped'],
} as const

const resumeSchema = {
  type: 'object',
  properties: { resumed: { type: 'boolean' } },
  required: ['resumed'],
} as const

// A page is the newest lines by default; `cursor` is the `nextCursor` a caller got back for the page above it.
const messageQuery = {
  type: 'object',
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    cursor: { type: 'string', minLength: 1 },
  },
  additionalProperties: false,
} as const

const DEFAULT_MESSAGE_LIMIT = 40

/** How often an idle stream sends a ping, so a proxy keeps the connection and a dead client is noticed. */
const HEARTBEAT_MS = 15_000

/**
 * How many bytes may sit unread in one subscriber's socket before its frames are dropped. A frame is the whole window,
 * so a client that starts reading again only has to wait for the next one; the alternative is a run slowed down by a
 * phone that is not listening.
 */
const STREAM_BUFFER_LIMIT = 4 * 1024 * 1024

/**
 * What a client that reconnects on its own (the browser's `EventSource`) waits: short, because the run did not pause
 * while it was gone. Cake's own client schedules its own backoff and ignores this.
 */
const RETRY_MS = 3000

const sendMessageBody = {
  type: 'object',
  properties: {
    message: { type: 'string', minLength: 1 },
    /** Send this one message even though the workspace's month has reached its budget cap. Never remembered. */
    budgetOverride: { type: 'boolean' },
  },
  required: ['message'],
  additionalProperties: false,
} as const

const answerQuestionBody = {
  type: 'object',
  properties: { answer: { type: 'string', minLength: 1, maxLength: 4000 } },
  required: ['answer'],
  additionalProperties: false,
} as const

/** What a person may do with a call waiting at its approval gate. The reason travels to the model on a deny. */
const approveToolCallBody = {
  type: 'object',
  properties: {
    decision: { type: 'string', enum: ['once', 'conversation', 'deny'] },
    reason: { type: 'string', minLength: 1, maxLength: 2000 },
  },
  required: ['decision'],
  additionalProperties: false,
} as const

const approvalSchema = {
  type: 'object',
  properties: { approved: { type: 'boolean' }, decision: { type: 'string' } },
  required: ['approved', 'decision'],
} as const

interface ThreadIdParams {
  threadId: string
}

interface ToolCallParams extends ThreadIdParams {
  callId: string
}

interface TodoItemParams extends ThreadIdParams {
  /** A path parameter, so it arrives as text; the schema already proved it is a positive integer. */
  itemId: string
}

interface PermissionModeBody {
  mode: PermissionMode
}

interface ThreadListQuery {
  /** `null` asks for the conversations filed under no project. */
  projectId?: string
  archived?: 'true' | 'false'
}

interface CreateThreadBody {
  title?: string | null
  agentId?: string
  projectId?: string
  areaId?: string
  environmentId?: string
}

interface MessageListQuery {
  limit?: number
  cursor?: string
}

interface SnapshotParams extends ThreadIdParams {
  /** A path parameter, so it arrives as text; the schema already proved it is a positive integer. */
  turn: string
}

interface RestoreSnapshotBody {
  paths?: readonly string[]
}

interface RevertSnapshotBody {
  path: string
  /** The hunk to put back, by its order in the file's diff; omitted puts the whole path back. */
  hunk?: number
}

interface ApproveToolCallBody {
  decision: 'once' | 'conversation' | 'deny'
  reason?: string
}

interface SendMessageBody {
  message: string
  /** Send this one message even though the workspace's month has reached its budget cap. Never remembered. */
  budgetOverride?: boolean
}

interface AnswerQuestionBody {
  answer: string
}

interface RenameThreadBody {
  title: string | null
}

type RunSettingsBody = RunSettingsPatch

interface SwitchAgentBody {
  agentId: string
}

const STREAM_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
} as const

const frame = (event: string, data: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** An idle stream's frame: a named event, because an `EventSource` never sees a comment, so a client could not tell a
 * quiet socket from a dead one. */
const ping = (): string => frame('ping', { time: Date.now() })

// `Date` would serialize through `String()`, which is not the ISO form the schema promises, so the mapping is explicit.
const toThread = (thread: ChatThread) => ({
  id: thread.id,
  title: thread.title,
  titleSource: thread.titleSource,
  agentId: thread.agentId,
  projectId: thread.projectId,
  areaId: thread.areaId,
  environmentId: thread.environmentId,
  permissionMode: thread.permissionMode,
  overrides: thread.overrides,
  archivedAt: thread.archivedAt === null ? null : thread.archivedAt.toISOString(),
  createdAt: thread.createdAt.toISOString(),
  updatedAt: thread.updatedAt.toISOString(),
})

const delegationSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    parentThreadId: { type: 'string' },
    parentConversationId: { type: 'number' },
    parentTaskId: { type: 'number' },
    parentCallId: { type: 'string' },
    subagentId: { type: 'string' },
    subagentName: { type: 'string' },
    childConversationId: { type: 'number' },
    status: { type: 'string', enum: ['running', 'done', 'failed'] },
    worktreePath: { type: ['string', 'null'] },
    worktreeBranch: { type: ['string', 'null'] },
    resultSummary: { type: ['string', 'null'] },
    todoItemId: { type: ['integer', 'null'] },
    startedAt: { type: 'string' },
    finishedAt: { type: ['string', 'null'] },
  },
  required: [
    'id',
    'parentThreadId',
    'parentConversationId',
    'parentTaskId',
    'parentCallId',
    'subagentId',
    'subagentName',
    'childConversationId',
    'status',
    'worktreePath',
    'worktreeBranch',
    'resultSummary',
    'todoItemId',
    'startedAt',
    'finishedAt',
  ],
} as const

const delegationListSchema = {
  type: 'object',
  properties: { delegations: { type: 'array', items: delegationSchema } },
  required: ['delegations'],
} as const

const todoExpectationSchema = {
  oneOf: [
    {
      type: 'object',
      properties: { kind: { const: 'exit' }, code: { type: 'integer' } },
      required: ['kind', 'code'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { kind: { const: 'contains' }, text: { type: 'string' } },
      required: ['kind', 'text'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { kind: { const: 'regex' }, pattern: { type: 'string' }, flags: { type: 'string' } },
      required: ['kind', 'pattern', 'flags'],
      additionalProperties: false,
    },
  ],
} as const

const todoCheckSchema = {
  type: 'object',
  properties: {
    // `repo` names a check `.cake/checks.json` declares: it has no command, expectation or timeout of its own.
    kind: { type: 'string', enum: ['command', 'repo'] },
    name: { type: 'string' },
    command: { type: ['string', 'null'] },
    expect: { anyOf: [todoExpectationSchema, { type: 'null' }] },
    timeoutSeconds: { type: ['integer', 'null'] },
  },
  required: ['kind', 'name', 'command', 'expect', 'timeoutSeconds'],
  additionalProperties: false,
} as const

const todoResultSchema = {
  type: 'object',
  properties: {
    passed: { type: 'boolean' },
    exitCode: { type: ['integer', 'null'] },
    at: { type: 'integer' },
    durationMs: { type: 'integer' },
    output: { type: ['string', 'null'] },
  },
  required: ['passed', 'exitCode', 'at', 'durationMs', 'output'],
  additionalProperties: false,
} as const

const todoAssigneeSchema = {
  type: 'object',
  properties: {
    delegationId: { type: 'string' },
    subagentId: { type: 'string' },
    name: { type: 'string' },
    status: { type: 'string', enum: ['running', 'done', 'failed'] },
    startedAt: { type: 'integer' },
    finishedAt: { type: ['integer', 'null'] },
    summary: { type: ['string', 'null'] },
  },
  required: ['delegationId', 'subagentId', 'name', 'status', 'startedAt', 'finishedAt', 'summary'],
  additionalProperties: false,
} as const

const todoItemSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    position: { type: 'integer' },
    title: { type: 'string' },
    detail: { type: 'string' },
    status: { type: 'string', enum: ['pending', 'in_progress', 'blocked', 'done'] },
    checks: { type: 'array', items: todoCheckSchema },
    results: { type: 'object', additionalProperties: todoResultSchema },
    verifiedAt: { type: ['integer', 'null'] },
    assignee: { anyOf: [todoAssigneeSchema, { type: 'null' }] },
    startedAt: { type: ['integer', 'null'] },
    finishedAt: { type: ['integer', 'null'] },
    outcome: { type: 'string' },
  },
  required: [
    'id', 'position', 'title', 'detail', 'status', 'checks', 'results', 'verifiedAt', 'assignee', 'startedAt',
    'finishedAt', 'outcome',
  ],
  additionalProperties: false,
} as const

const todoListSchema = {
  type: 'object',
  properties: {
    items: { type: 'array', items: todoItemSchema },
    done: { type: 'integer' },
    total: { type: 'integer' },
    failingChecks: { type: 'integer' },
  },
  required: ['items', 'done', 'total', 'failingChecks'],
  additionalProperties: false,
} as const

const toDelegation = (delegation: DelegationRecord) => ({
  ...delegation,
  startedAt: delegation.startedAt.toISOString(),
  finishedAt: delegation.finishedAt === null ? null : delegation.finishedAt.toISOString(),
})

const notFound = (): AppError =>
  new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })

/**
 * A conversation the list shows has changed, so every other client reads the list again. Published from the route rather
 * than from the repository, because it is the request that knows the write went through rather than being refused.
 */
const threadListChanged = (): void => cakeEvents.publish({ type: 'threads' })

export const threadRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  server.get<{ Querystring: ThreadListQuery }>(
    '/threads',
    { schema: { querystring: threadListQuery, response: { 200: threadListSchema } } },
    async (request) => ({
      threads: (
        await options.agent.threads({
          projectId: request.query.projectId,
          archived: request.query.archived === 'true',
        })
      ).map(toThread),
    }),
  )

  server.get<{ Params: ThreadIdParams }>(
    '/threads/:threadId',
    { schema: { params: threadIdParams, response: { 200: threadSchema } } },
    async (request) => {
      const thread = await options.agent.thread(request.params.threadId)
      if (thread === undefined) throw notFound()

      return toThread(thread)
    },
  )

  server.post<{ Body: CreateThreadBody }>(
    '/threads',
    { schema: { body: createThreadBody, response: { 201: threadSchema } } },
    async (request, reply) => {
      const created = await options.agent.createThread({
        title: request.body.title ?? null,
        agentId: request.body.agentId,
        ...(request.body.projectId === undefined ? {} : { projectId: request.body.projectId }),
        ...(request.body.areaId === undefined ? {} : { areaId: request.body.areaId }),
        ...(request.body.environmentId === undefined ? {} : { environmentId: request.body.environmentId }),
      })
      threadListChanged()

      return reply.code(201).send(toThread(created))
    },
  )

  server.post<{ Params: ThreadIdParams }>(
    '/threads/:threadId/archive',
    { schema: { params: threadIdParams, response: { 200: threadSchema } } },
    async (request) => {
      const thread = await options.agent.archiveThread(request.params.threadId)
      if (thread === undefined) throw notFound()
      threadListChanged()

      return toThread(thread)
    },
  )

  server.post<{ Params: ThreadIdParams }>(
    '/threads/:threadId/restore',
    { schema: { params: threadIdParams, response: { 200: threadSchema } } },
    async (request) => {
      const thread = await options.agent.restoreThread(request.params.threadId)
      if (thread === undefined) throw notFound()
      threadListChanged()

      return toThread(thread)
    },
  )

  server.patch<{ Params: ThreadIdParams; Body: RenameThreadBody }>(
    '/threads/:threadId',
    { schema: { params: threadIdParams, body: renameThreadBody, response: { 200: threadSchema } } },
    async (request) => {
      const thread = await options.agent.renameThread(request.params.threadId, request.body.title)
      if (thread === undefined) throw notFound()
      threadListChanged()

      return toThread(thread)
    },
  )

  server.patch<{ Params: ThreadIdParams; Body: RunSettingsBody }>(
    '/threads/:threadId/run-settings',
    { schema: { params: threadIdParams, body: runSettingsBody, response: { 200: threadSchema } } },
    async (request) => {
      const thread = await options.agent.updateThreadRunSettings(request.params.threadId, request.body)
      if (thread === undefined) throw notFound()

      return toThread(thread)
    },
  )

  server.patch<{ Params: ThreadIdParams; Body: SwitchAgentBody }>(
    '/threads/:threadId/agent',
    { schema: { params: threadIdParams, body: switchAgentBody, response: { 200: agentSwitchSchema } } },
    async (request) => {
      const switched = await options.agent.switchThreadAgent(request.params.threadId, request.body.agentId)
      if (switched === undefined) throw notFound()
      // The list files a conversation under the agent that answers it, so a switch is a move.
      threadListChanged()

      return { ...toThread(switched.thread), clearedOverrides: switched.clearedOverrides }
    },
  )

  // Ask, or do not ask: the switch under the composer. Read by the gate before every call, so it decides the next one.
  server.patch<{ Params: ThreadIdParams; Body: PermissionModeBody }>(
    '/threads/:threadId/permission-mode',
    { schema: { params: threadIdParams, body: permissionModeBody, response: { 200: permissionModeSchema } } },
    async (request) => {
      const switched = await options.agent.setThreadPermissionMode(request.params.threadId, request.body.mode)
      if (switched === undefined) throw notFound()

      return { ...toThread(switched.thread), autoApproved: switched.autoApproved }
    },
  )

  server.get<{ Params: ThreadIdParams }>(
    '/threads/:threadId/delegations',
    { schema: { params: threadIdParams, response: { 200: delegationListSchema } } },
    async (request) => {
      if ((await options.agent.thread(request.params.threadId)) === undefined) throw notFound()

      return { delegations: (await options.agent.delegations(request.params.threadId)).map(toDelegation) }
    },
  )

  server.get<{ Params: ThreadIdParams; Querystring: MessageListQuery }>(
    '/threads/:threadId/messages',
    { schema: { params: threadIdParams, querystring: messageQuery, response: { 200: messageListSchema } } },
    async (request) =>
      options.agent.messages(request.params.threadId, {
        limit: request.query.limit ?? DEFAULT_MESSAGE_LIMIT,
        cursor: request.query.cursor,
      }),
  )

  server.get<{ Params: TodoItemParams }>(
    '/threads/:threadId/todos/:itemId',
    { schema: { params: todoItemParams, response: { 200: todoItemSchema } } },
    async (request) => {
      const item = await options.agent.todoItem(request.params.threadId, Number.parseInt(request.params.itemId, 10))
      if (item === undefined) throw notFound()

      return item
    },
  )

  server.get<{ Params: ThreadIdParams }>(
    '/threads/:threadId/todos',
    { schema: { params: threadIdParams, response: { 200: todoListSchema } } },
    async (request) => await options.agent.todos(request.params.threadId),
  )

  server.get<{ Params: ToolCallParams }>(
    '/threads/:threadId/tool-calls/:callId',
    { schema: { params: toolCallParams, response: { 200: toolCallDetailsSchema } } },
    async (request) => {
      const details = await options.agent.toolCallDetails(request.params.threadId, request.params.callId)
      if (details === undefined) throw notFound()

      return details
    },
  )

  // Estimated, not measured: the panel draws a share of the window, and a thread has to have one before the provider
  // has answered once.
  server.get<{ Params: ThreadIdParams }>(
    '/threads/:threadId/context',
    { schema: { params: threadIdParams, response: { 200: contextUsageSchema } } },
    async (request) => options.agent.contextUsage(request.params.threadId),
  )

  // The conversation's context and spend over time. Derived from the transcript on every call rather than stored: the
  // usage each answer carries is the record, and a stored copy would drift from it.
  server.get<{ Params: ThreadIdParams }>(
    '/threads/:threadId/insights',
    { schema: { params: threadIdParams, response: { 200: insightsSchema } } },
    async (request) => options.agent.insights(request.params.threadId),
  )

  // The turns this conversation left in its workspace store, and the way back to one of them. Both run the same
  // commands the `snapshots` tool runs, in the same container, so the panel and the agent cannot disagree.
  server.get<{ Params: ThreadIdParams }>(
    '/threads/:threadId/snapshots',
    { schema: { params: threadIdParams, response: { 200: snapshotListSchema } } },
    async (request) => ({ snapshots: await options.agent.snapshots(request.params.threadId) }),
  )

  server.post<{ Params: SnapshotParams; Body: RestoreSnapshotBody }>(
    '/threads/:threadId/snapshots/:turn/restore',
    { schema: { params: snapshotParams, body: restoreBody, response: { 200: restoreResultSchema } } },
    async (request) => {
      const turn = Number.parseInt(request.params.turn, 10)

      return await options.agent.restoreSnapshot(request.params.threadId, turn, request.body?.paths)
    },
  )

  // What one of those turns changed, and the way back for a single path or a single hunk of one. The diff is read from
  // the same store the snapshot and restore commands write, so the view and the agent cannot disagree about it.
  server.get<{ Params: SnapshotParams }>(
    '/threads/:threadId/snapshots/:turn/diff',
    { schema: { params: snapshotParams, response: { 200: snapshotDiffSchema } } },
    async (request) => await options.agent.snapshotDiff(request.params.threadId, Number.parseInt(request.params.turn, 10)),
  )

  server.post<{ Params: SnapshotParams; Body: RevertSnapshotBody }>(
    '/threads/:threadId/snapshots/:turn/revert',
    { schema: { params: snapshotParams, body: revertBody, response: { 200: revertResultSchema } } },
    async (request) => await options.agent.revertSnapshotPath(
      request.params.threadId,
      Number.parseInt(request.params.turn, 10),
      request.body.path,
      request.body.hunk ?? null,
    ),
  )

  // The stream is the transcript: it opens with the current window and then follows every commit, including the answer
  // arriving in parts. Sending returns before the answer exists, so this is where a run becomes visible. Nothing here
  // reads from the client: a subscriber that stops reading costs its own socket buffer and never the run.
  server.get<{ Params: ThreadIdParams }>('/threads/:threadId/stream', async (request, reply) => {
    const queued: string[] = []
    // Frames are held until the headers are out, so a thread that does not exist is still a JSON 404.
    let write: (frame: string) => void = (bytes) => queued.push(bytes)
    let detach: StopWatch | undefined
    // The watcher can end before the response is set up; that ending is answered once there is a socket to close.
    let ended = false
    let endStream = (): void => {
      ended = true
    }

    try {
      detach = await options.agent.watch(
        request.params.threadId,
        (update: ThreadUpdate) => {
          write(frame('update', update))
        },
        // Read through the binding, not copied: until the response is set up this only records the ending.
        () => endStream(),
      )
    } catch (error) {
      detach?.().catch(() => undefined)

      throw error
    }

    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, STREAM_HEADERS)
    raw.write(`retry: ${RETRY_MS}\n\n`)
    for (const bytes of queued) raw.write(bytes)
    write = (bytes) => {
      if (raw.writableLength > STREAM_BUFFER_LIMIT) return
      raw.write(bytes)
    }

    // Named, not a comment: the client's own liveness only knows what an `EventSource` can see.
    const heartbeat = setInterval(() => write(ping()), HEARTBEAT_MS)
    let closing = false

    const close = async (): Promise<void> => {
      if (closing) return
      closing = true
      clearInterval(heartbeat)
      write = () => {
        // The socket is gone; a late frame has nowhere to go.
      }
      await detach?.()
      raw.end()
    }

    // `raw` is the response, and the one close that means the subscriber is gone; `request.raw` also emits it.
    raw.on('close', () => {
      // Detaching can fail on a harness the database already dropped, and an unhandled rejection here would crash the
      // process over a client that simply closed its tab.
      void close().catch((error: unknown) => {
        request.log.error({ err: error }, 'failed to detach a closed thread stream')
      })
    })

    // A watcher that ended (its Session failed) gives up its socket too: the browser reconnects, and the next watch opens
    // on the Session the next request rebuilt, so the pane is never left following a stream that cannot speak again.
    endStream = () => {
      void close().catch((error: unknown) => {
        request.log.error({ err: error }, 'failed to close an ended thread stream')
      })
    }
    if (ended) endStream()
  })

  server.post<{ Params: ThreadIdParams; Body: SendMessageBody }>(
    '/threads/:threadId/messages',
    {
      schema: { params: threadIdParams, body: sendMessageBody, response: { 202: submissionSchema } },
    },
    async (request, reply) => {
      const submissionId = await options.agent.submit(request.params.threadId, request.body.message, {
        budgetOverride: request.body.budgetOverride === true,
      })

      return reply.code(202).send({ submissionId })
    },
  )

  server.post<{ Params: ThreadIdParams }>(
    '/threads/:threadId/stop',
    { schema: { params: threadIdParams, response: { 200: stopSchema } } },
    async (request) => {
      // Answers only once the run has stopped, so the client is not guessing whether the click was heard. Nothing to
      // stop is not a failure: an idle conversation stays idle.
      await options.agent.stopThread(request.params.threadId)

      return { stopped: true }
    },
  )

  // Resume without typing: durable continues the context the stopped, interrupted or failed run left behind. This is the
  // action behind the pane's "why did it stop" banner, and a 202 only means the run was admitted.
  server.post<{ Params: ThreadIdParams }>(
    '/threads/:threadId/resume',
    { schema: { params: threadIdParams, response: { 202: resumeSchema } } },
    async (request, reply) => {
      await options.agent.resumeThread(request.params.threadId)

      return reply.code(202).send({ resumed: true })
    },
  )

  server.post<{ Params: ToolCallParams; Body: AnswerQuestionBody }>(
    '/threads/:threadId/questions/:callId/answer',
    {
      schema: {
        params: toolCallParams,
        body: answerQuestionBody,
        response: { 200: { type: 'object', properties: { answered: { type: 'boolean' } }, required: ['answered'] } },
      },
    },
    async (request, reply) => {
      const result = await options.agent.answerQuestion(
        request.params.threadId,
        request.params.callId,
        request.body.answer,
      )
      if (result === 'not-found') {
        throw new AppError('no waiting ask_user call was found', {
          statusCode: 404,
          code: 'QUESTION_NOT_FOUND',
        })
      }
      if (result === 'already-answered') {
        throw new AppError('this question has already been answered', {
          statusCode: 409,
          code: 'QUESTION_ALREADY_ANSWERED',
        })
      }

      return reply.code(200).send({ answered: true })
    },
  )

  server.post<{ Params: ToolCallParams; Body: ApproveToolCallBody }>(
    '/threads/:threadId/approvals/:callId',
    {
      schema: {
        params: toolCallParams,
        body: approveToolCallBody,
        response: { 200: approvalSchema },
      },
    },
    async (request, reply) => {
      const { decision, reason } = request.body
      const result = await options.agent.approveToolCall(
        request.params.threadId,
        request.params.callId,
        reason === undefined ? { decision } : { decision, reason },
      )
      if (result === 'not-found') {
        throw new AppError('no tool call is waiting for an approval', {
          statusCode: 404,
          code: 'APPROVAL_NOT_FOUND',
        })
      }
      if (result === 'already-decided') {
        throw new AppError('this tool call is no longer waiting for a decision', {
          statusCode: 409,
          code: 'APPROVAL_ALREADY_DECIDED',
        })
      }

      return reply.code(200).send({ approved: result === 'approved', decision })
    },
  )
}
