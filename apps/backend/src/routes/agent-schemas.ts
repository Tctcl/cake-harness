import { parseApprovalPolicy } from '../approvals/policy.js'
import type { AgentInput, AgentPatch, AgentProfile } from '../agents/agent-repository.js'
import { THINKING_LEVELS } from '../agents/agent-repository.js'
import { AppError } from '../errors.js'
import type { SubagentInput, SubagentPatch, SubagentProfile } from '../subagents/subagent-repository.js'

/**
 * The request and response shapes the agent routes share. A profile is reachable from two places, so the routes that
 * create one on the owner (`routes/agents.ts`) and the routes that create one inside a project
 * (`routes/project-overrides.ts`) must agree on what a body may carry and what a response promises.
 */
export const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

export const agentIdParams = {
  type: 'object',
  properties: { agentId: { type: 'string', pattern: uuid } },
  required: ['agentId'],
  additionalProperties: false,
} as const

export const subagentIdParams = {
  type: 'object',
  properties: { subagentId: { type: 'string', pattern: uuid } },
  required: ['subagentId'],
  additionalProperties: false,
} as const

/**
 * A policy as the settings screens send it: a layer, so every field is optional and an absent one leaves the layer
 * below it alone. The patterns are checked as regular expressions where they are stored, not here, so the error names
 * the rule.
 */
export const approvalPolicyBody = {
  type: 'object',
  properties: {
    tools: {
      type: 'object',
      additionalProperties: { type: 'string', enum: ['allow', 'ask', 'deny'] },
    },
    commands: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 60 },
          label: { type: 'string', minLength: 1, maxLength: 200 },
          pattern: { type: 'string', minLength: 1, maxLength: 400 },
          decision: { type: 'string', enum: ['allow', 'ask', 'deny'] },
        },
        required: ['id', 'label', 'pattern', 'decision'],
        additionalProperties: false,
      },
    },
    outsideWorkspace: { type: 'string', enum: ['allow', 'ask', 'deny'] },
  },
  additionalProperties: false,
} as const

/** A stored pattern that cannot compile would make every shell command it should catch slip past the rule. */
const checkedPolicy = (value: unknown) => {
  const policy = parseApprovalPolicy(value)
  for (const rule of policy.commands) {
    try {
      new RegExp(rule.pattern)
    } catch {
      throw new AppError(`the pattern of the rule "${rule.id}" is not a regular expression`, {
        statusCode: 400,
        code: 'APPROVAL_PATTERN_INVALID',
      })
    }
  }

  return policy
}

// Archiving is a filter, not a second resource, so it rides on the list as a query flag: absent means live rows only.
export const archivedQuery = {
  type: 'object',
  properties: { archived: { type: 'string', enum: ['true', 'false'] } },
  additionalProperties: false,
} as const

export interface ArchivedQuery {
  archived?: 'true' | 'false'
}

export const notFound = (message: string, code: string): AppError => new AppError(message, { statusCode: 404, code })

/** A body that carries a policy gets it validated once, here, so no repository ever stores an unreadable one. */
export const withPolicy = <T extends { readonly approvalPolicy?: unknown }>(
  body: T,
): Omit<T, 'approvalPolicy'> & { approvalPolicy?: ReturnType<typeof checkedPolicy> } => {
  const { approvalPolicy, ...rest } = body

  return approvalPolicy === undefined ? rest : { ...rest, approvalPolicy: checkedPolicy(approvalPolicy) }
}

export const agentProperties = {
  id: { type: 'string' },
  // `null` is a global definition: seeded once per owner and visible in every project.
  projectId: { type: ['string', 'null'] },
  name: { type: 'string' },
  description: { type: 'string' },
  isDefault: { type: 'boolean' },
  allowAll: { type: 'boolean' },
  systemPromptAppend: { type: 'string' },
  instructions: { type: 'string' },
  credentialId: { type: ['string', 'null'] },
  modelId: { type: ['string', 'null'] },
  thinkingLevel: { type: 'string' },
  approvalPolicy: approvalPolicyBody,
  archivedAt: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

export const agentSchema = {
  type: 'object',
  properties: agentProperties,
  required: [
    'id',
    'projectId',
    'name',
    'description',
    'isDefault',
    'allowAll',
    'systemPromptAppend',
    'instructions',
    'credentialId',
    'modelId',
    'thinkingLevel',
    'approvalPolicy',
    'archivedAt',
    'createdAt',
    'updatedAt',
  ],
} as const

export const agentListSchema = {
  type: 'object',
  properties: { agents: { type: 'array', items: agentSchema } },
  required: ['agents'],
} as const

/** What an agent runs with. `null` hands the key or the model back to the install default. */
const runSettingsProperties = {
  credentialId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
  modelId: { anyOf: [{ type: 'string', minLength: 1, maxLength: 200 }, { type: 'null' }] },
  thinkingLevel: { type: 'string', enum: [...THINKING_LEVELS] },
} as const

export const createAgentBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    allowAll: { type: 'boolean' },
    systemPromptAppend: { type: 'string' },
    instructions: { type: 'string' },
    approvalPolicy: approvalPolicyBody,
    ...runSettingsProperties,
  },
  required: ['name'],
  additionalProperties: false,
} as const

export const updateAgentBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    allowAll: { type: 'boolean' },
    systemPromptAppend: { type: 'string' },
    instructions: { type: 'string' },
    approvalPolicy: approvalPolicyBody,
    ...runSettingsProperties,
  },
  additionalProperties: false,
} as const

export type CreateAgentBody = Omit<AgentInput, 'approvalPolicy'> & { approvalPolicy?: unknown }

export type UpdateAgentBody = Omit<AgentPatch, 'approvalPolicy'> & { approvalPolicy?: unknown }

export type CreateSubagentBody = SubagentInput

export type UpdateSubagentBody = SubagentPatch

export const toAgent = (agent: AgentProfile) => ({
  ...agent,
  archivedAt: agent.archivedAt === null ? null : agent.archivedAt.toISOString(),
  createdAt: agent.createdAt.toISOString(),
  updatedAt: agent.updatedAt.toISOString(),
})

export const subagentProperties = {
  id: { type: 'string' },
  projectId: { type: ['string', 'null'] },
  name: { type: 'string' },
  description: { type: 'string' },
  allowAll: { type: 'boolean' },
  // Callable from every project that can see it, without a caller row per parent.
  callableByAll: { type: 'boolean' },
  systemPromptAppend: { type: 'string' },
  instructions: { type: 'string' },
  credentialId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
  modelId: { type: 'string', minLength: 1, maxLength: 200 },
  thinkingLevel: { type: 'string', enum: [...THINKING_LEVELS] },
  allowedModels: {
    type: 'array',
    items: { type: 'string', minLength: 1, maxLength: 200 },
    minItems: 1,
    uniqueItems: true,
  },
  callableBy: { type: 'array', items: { type: 'string', pattern: uuid }, uniqueItems: true },
  archivedAt: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

export const subagentSchema = {
  type: 'object',
  properties: subagentProperties,
  required: [
    'id',
    'projectId',
    'name',
    'description',
    'allowAll',
    'callableByAll',
    'systemPromptAppend',
    'instructions',
    'credentialId',
    'modelId',
    'thinkingLevel',
    'allowedModels',
    'callableBy',
    'archivedAt',
    'createdAt',
    'updatedAt',
  ],
} as const

export const subagentListSchema = {
  type: 'object',
  properties: { subagents: { type: 'array', items: subagentSchema } },
  required: ['subagents'],
} as const

export const createSubagentBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: subagentProperties.description,
    allowAll: subagentProperties.allowAll,
    callableByAll: subagentProperties.callableByAll,
    systemPromptAppend: subagentProperties.systemPromptAppend,
    instructions: subagentProperties.instructions,
    credentialId: subagentProperties.credentialId,
    modelId: subagentProperties.modelId,
    thinkingLevel: subagentProperties.thinkingLevel,
    allowedModels: subagentProperties.allowedModels,
    callableBy: subagentProperties.callableBy,
  },
  required: ['name', 'modelId', 'allowedModels'],
  additionalProperties: false,
} as const

export const updateSubagentBody = { ...createSubagentBody, required: [] } as const

export const toSubagent = (subagent: SubagentProfile) => ({
  ...subagent,
  archivedAt: subagent.archivedAt === null ? null : subagent.archivedAt.toISOString(),
  createdAt: subagent.createdAt.toISOString(),
  updatedAt: subagent.updatedAt.toISOString(),
})
