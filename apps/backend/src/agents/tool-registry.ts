import type { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode'
import { createCodingTools } from '@earendil-works/pi-durable/tools'
import { createRegistry } from '@earendil-works/pi-durable'
import type { Registry } from '@earendil-works/pi-durable'

import { gateTool } from '../approvals/approval-gate.js'
import type { ApprovalGateOptions } from '../approvals/approval-gate.js'
import { createCakeExtension, createSubagentCakeExtension } from './cake-extension.js'
import type { ArtifactSummary, SendArtifactInput } from '../artifacts/api.js'
import { createArtifactsExtension } from '../capabilities/artifacts.js'
import { createBashTool } from '../capabilities/bash.js'
import { createAskUserExtension } from '../capabilities/ask-user.js'
import { createReadonlyToolsExtension } from '../capabilities/readonly-tools.js'
import { createRenderExtension } from '../capabilities/render.js'
import { createResultLimitsExtension } from '../capabilities/result-limits.js'
import { createSnapshotVerifyExtension } from '../capabilities/snapshots.js'
import { createStateExtension } from '../capabilities/state.js'
import { createProjectToolsExtension } from '../capabilities/project-tools.js'
import type { ProjectToolsPort } from '../capabilities/project-tools.js'
import { createTodosExtension } from '../capabilities/todos.js'
import { createTriggerCreateExtension } from '../capabilities/trigger-create.js'
import type { TriggerCreatePort } from '../capabilities/trigger-create.js'
import { createWebExtension } from '../capabilities/web.js'
import type { WebSearchResolver } from '../capabilities/web.js'
import type { DelegationRepository } from '../delegations/delegation-repository.js'
import { createDelegateExtension } from '../delegations/delegate.js'
import type { DelegateExtensionOptions } from '../delegations/delegate.js'
import { createJobExtension } from '../jobs/job-task.js'
import { createSnapshotsExtension } from '../snapshots/snapshot-task.js'
import type { ShellRuns } from '../shells/runs.js'
import type { HarnessTelemetry } from '../telemetry/emitter.js'
import { withToolCall } from '../telemetry/tool-call.js'
import type { ConversationStateRepository } from '../threads/conversation-state.js'
import type { ConversationTodosRepository } from '../threads/conversation-todos.js'

export interface ToolRegistryOptions {
  /** The frozen system prompt append of one conversation, for the `cake` extension. */
  readonly systemPrompt: (conversationId: number) => Promise<string>
  /** The same for a sub agent, whose append is its own setting. */
  readonly subagentSystemPrompt: (conversationId: number) => Promise<string>
  /** The pinned block the `state` tool writes. */
  readonly states: Pick<ConversationStateRepository, 'write'>
  /** The task list the `todo_update` and `todo_complete` tools own. */
  readonly todos: Pick<ConversationTodosRepository, 'read' | 'replace' | 'record'>
  /**
   * The conversation's delegations by id, so `todo_update` can put an item under the sub agent that owns it. Absent
   * where nothing can delegate, and then `todo_update` refuses an assignment rather than storing a link to nothing.
   */
  readonly delegations?: Pick<DelegationRepository, 'find'> | undefined
  /** The sandbox `codemode` runs a script in, shared by every conversation of the process. */
  readonly sandbox: CodemodeSandbox
  /** The shell runs of the process, which the agent terminal tab watches. */
  readonly runs: ShellRuns
  readonly delegate: DelegateExtensionOptions
  /** The co-author trailer a run's `bash` carries, read per call; undefined when the install adds none. */
  readonly coAuthor: () => Promise<string | undefined>
  /** What a conversation's project tracks: the `project_*` tools read and write those rows and nothing else. */
  readonly projects: ProjectToolsPort
  /** The web-search backend `web_search` spends, read per call; `undefined` until one is configured. */
  readonly webSearch: WebSearchResolver
  /** Where the approval policy of a conversation comes from; every tool call passes through it. */
  readonly approvals: ApprovalGateOptions
  /** Where `artifact_send` puts the file it was given: the conversation's own collection. */
  readonly artifacts: { readonly send: (input: SendArtifactInput) => Promise<ArtifactSummary> }
  /** Where `trigger_create` builds a trigger: in the conversation's project, with its agent. */
  readonly triggers: TriggerCreatePort
  /**
   * The harness event stream: every tool call is reported through it, and the todo gate's checks too. Absent where nothing
   * observes the registry — a test that builds it for tool selection alone — and then a call writes no row.
   */
  readonly telemetry?: HarnessTelemetry | undefined
}

/**
 * The process-wide registry: every extension Cake can offer a conversation, installed once at startup. Tool selection is
 * a view of this snapshot, so an extension missing here is missing from every turn — including the result bound, which no
 * grant names and which therefore has to be installed deliberately (see `tool-selection.ts`).
 *
 * One function rather than a list in the middle of `createAgent`, so the registry the tests build is the registry the
 * process runs instead of a hand-kept copy of it that can drift.
 */
export const createToolRegistry = (options: ToolRegistryOptions): Registry => {
  const registry = createRegistry()
  // The prompts are frozen per conversation by its first request: the provider caches the longest identical prefix, so
  // an edit to either setting applies to new conversations rather than rewriting the start of every running one.
  registry.install(createCakeExtension(options.systemPrompt))
  registry.install(createSubagentCakeExtension(options.subagentSystemPrompt))
  // Cake's `bash` in place of the coding tools' own: it waits for the command like that one, and hands it to a background
  // job only when the model asks it to, so the round sits on a build only when the model chose to keep working instead.
  // `read`, `write` and `edit` stay as they are: their result is what the next step needs.
  const coding = createCodingTools()
  registry.install({
    ...coding,
    tools: [...(coding.tools ?? []).filter((tool) => tool.name !== 'bash'), createBashTool({
      runs: options.runs,
      coAuthor: options.coAuthor,
    })],
  })
  registry.install(createJobExtension({ runs: options.runs }))
  registry.install(createReadonlyToolsExtension())
  registry.install(createWebExtension({ webSearch: options.webSearch }))
  registry.install(createRenderExtension())
  // The one tool that puts a file in front of the person rather than in front of the model. Selected by grant like the
  // others, and only where a workspace tree exists, because its path mode reads through the same environment.
  registry.install(createArtifactsExtension(options.artifacts))
  registry.install(createCodemodeExtension({ sandbox: options.sandbox, models: false }))
  registry.install(createStateExtension({ states: options.states }))
  // The list the agent writes and the harness verifies: selecting it by grant, not with the prompt section, is what keeps
  // a restricted agent from gaining write access to a list it does not own.
  registry.install(createTodosExtension({ todos: options.todos, delegations: options.delegations, telemetry: options.telemetry }))
  // The project's own record: no environment, so General can hold these too, exactly like the todo tools.
  registry.install(createProjectToolsExtension({ projects: options.projects }))
  // Work that outlives the run: the tool is installed here and gated like every other, and an install's default policy
  // makes it ask first, because a trigger keeps firing after this conversation is closed.
  registry.install(createTriggerCreateExtension({ triggers: options.triggers }))
  // The store, the `snapshots` tool and the per-turn snapshot: installed here so the catalog carries the tool, and
  // selected by every conversation, because the snapshot is Cake's job and not a grant the agent has to ask for.
  registry.install(createSnapshotsExtension())
  // The read-only half of that tool, selected instead by a verify delegation: a wrap by name, because durable stores a
  // child's tools as names and resolves them here again.
  registry.install(createSnapshotVerifyExtension())
  registry.install(createAskUserExtension())
  registry.install(createDelegateExtension(options.delegate))
  // Bounds what a tool result puts in the model's context. It rides on every turn's selection rather than on a grant, so
  // installing it here is the whole of making it real: nothing else names it.
  registry.install(createResultLimitsExtension())

  // Last, and as a second pass over our own snapshot: every tool above is re-installed with the approval gate in front
  // of its `execute`. Nothing else about a tool changes, and an extension this function gains later is gated without
  // anybody remembering to gate it. See `approvals/approval-gate.ts` for why the gate is a tool's own boundary rather
  // than a wrap: pi-durable's wraps may not park, which is exactly what "ask" has to do.
  for (const extension of registry.snapshot().installed()) {
    const tools = extension.tools ?? []
    if (tools.length === 0) continue
    const telemetry = options.telemetry
    registry.install({
      ...extension,
      // The gate is inside the measurement, so a call that was refused or parked is still a call that happened.
      tools: telemetry === undefined
        ? tools.map((tool) => gateTool(tool, options.approvals))
        : tools.map((tool) => withToolCall(gateTool(tool, options.approvals), { telemetry })),
    })
  }

  return registry
}
