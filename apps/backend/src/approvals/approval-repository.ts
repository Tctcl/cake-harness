import type { Pool } from 'pg'

import type { PostgresSchema } from '../storage/postgres/schema.js'
import { withClient } from '../storage/postgres/db.js'
import { rowsOf } from '../storage/postgres/db.js'
import { approvalPolicyOf, resolvePolicy } from './policy.js'
import type { ApprovalPolicy, ApprovalPolicyLayer } from './policy.js'

interface LayerRow {
  readonly agent_policy: unknown
  readonly project_policy: unknown
}

/**
 * What decides one conversation's tool calls. A conversation is either a thread's or a delegation's child, and in both
 * cases the profile that runs it and the project it runs in are rows away; a conversation that names none (one an older
 * version left behind, or a thread whose row is gone) answers with no layers, which is the built-in policy.
 */
export interface ApprovalLayers {
  readonly agent: ApprovalPolicyLayer | undefined
  readonly project: ApprovalPolicyLayer | undefined
}

const NO_LAYERS: ApprovalLayers = { agent: undefined, project: undefined }

/**
 * The approval policy in force for a conversation, read where it is set rather than carried in memory: a person who
 * edits a policy expects the next call to obey it, and a process that restarted has no memory to be stale.
 */
export class ApprovalRepository {
  readonly #pool: Pool
  readonly #query: string

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    const { tables } = schema
    // A thread's conversation and a delegation's child conversation are the only two a tool runs in.
    this.#query = `
      SELECT a.approval_policy AS agent_policy, p.approval_policy AS project_policy
        FROM ${tables.chatThreads} t
        JOIN ${tables.agents} a ON a.id = t.agent_id
        LEFT JOIN ${tables.projects} p ON p.id = t.project_id
       WHERE t.durable_conversation_id = $1
      UNION ALL
      SELECT a.approval_policy, p.approval_policy
        FROM ${tables.delegations} d
        JOIN ${tables.agents} a ON a.id = d.subagent_id
        JOIN ${tables.chatThreads} t ON t.id = d.parent_thread_id
        LEFT JOIN ${tables.projects} p ON p.id = t.project_id
       WHERE d.child_conversation_id = $1
       LIMIT 1`
  }

  /** The layer that decides one conversation, before the built-in defaults are folded in. */
  async layersFor(conversationId: number): Promise<ApprovalLayers> {
    const rows = await withClient(this.#pool, (client) =>
      rowsOf<LayerRow>(client, this.#query, [conversationId]),
    )
    const row = rows[0]
    if (row === undefined) return NO_LAYERS

    return { agent: approvalPolicyOf(row.agent_policy), project: approvalPolicyOf(row.project_policy) }
  }

  /** The policy the gate evaluates for one conversation. */
  async policyFor(conversationId: number): Promise<ApprovalPolicy> {
    return resolvePolicy(await this.layersFor(conversationId))
  }
}
