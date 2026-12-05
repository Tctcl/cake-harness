import { useState } from 'react'
import { ChevronDownIcon } from 'lucide-react'

import type { ChatAgent, ChatThread, PermissionMode, RunSettingsOverrideKey, RunSettingsPatch } from '../../lib/chat-api.ts'
import {
  DEFAULT_MODEL_ID,
  THINKING_LEVELS,
  setThreadPermissionMode,
  switchThreadAgent,
  updateThreadRunSettings,
} from '../../lib/chat-api.ts'
import type { Choices } from '../../lib/model-choices.ts'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx'

/** The value a radio item uses for "no override": Radix reserves the empty string for "no selection". */
const AGENT_DEFAULT = 'agent-default'

/** How a dropped override is named to the reader: the column name is the backend's, not theirs. */
const OVERRIDE_LABELS: Record<RunSettingsOverrideKey, string> = {
  modelId: 'model',
  thinkingLevel: 'thinking level',
}

/** What each mode is called, and what it does, in the menu that switches it. */
const PERMISSION_MODES: readonly { readonly mode: PermissionMode; readonly label: string; readonly hint: string }[] = [
  {
    mode: 'ask',
    label: 'Ask',
    hint: 'A tool call that needs approval waits for your answer.',
  },
  {
    mode: 'yolo',
    label: 'YOLO',
    hint: 'Every tool call that would need approval runs without asking. Grants still decide what the agent may use.',
  },
]

/** Amber, because YOLO means calls run unasked: the switch has to be impossible to miss in a screenshot of the box. */
const yoloTriggerClass =
  'border border-amber-500/60 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'

const triggerClass =
  'flex h-7 min-w-0 max-w-[11rem] items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 disabled:hover:bg-transparent'

/** The workspace's agents, and what the current agent runs with unless this conversation overrides it. */
export interface ComposerAgentState {
  readonly thread: ChatThread
  readonly agent: ChatAgent
  readonly agents: readonly ChatAgent[]
  readonly choices: Choices
}

/**
 * Quick settings for one conversation, inside the composer's box: who answers it, and the model and thinking level its next
 * message runs with. Which account pays is not a setting here: the model's route decides that.
 */
export function RunControls({
  value,
  onChange,
  onError,
}: {
  value: ComposerAgentState
  onChange: (next: { readonly thread: ChatThread; readonly agent: ChatAgent }) => void
  onError: (message: string | null) => void
}) {
  const { thread, agent, agents, choices } = value
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const defaultModelId = agent.modelId ?? DEFAULT_MODEL_ID
  const modelMissing =
    thread.overrides.modelId !== null && !choices.models.some((model) => model.id === thread.overrides.modelId)

  const effectiveModelId = thread.overrides.modelId ?? defaultModelId
  const effectiveModelName =
    choices.models.find((model) => model.id === effectiveModelId)?.name ?? effectiveModelId
  const effectiveThinking = thread.overrides.thinkingLevel ?? agent.thinkingLevel

  const change = (patch: RunSettingsPatch): void => {
    const previous = thread
    setBusy(true)
    onError(null)
    onChange({ thread: { ...thread, overrides: { ...thread.overrides, ...patch } }, agent })

    void updateThreadRunSettings(thread.id, patch).then(
      (updated) => {
        onChange({ thread: updated, agent })
        setBusy(false)
      },
      (failure: unknown) => {
        onChange({ thread: previous, agent })
        onError(failure instanceof Error ? failure.message : 'the run settings could not be saved')
        setBusy(false)
      },
    )
  }

  const setMode = (mode: PermissionMode): void => {
    // The current mode is already checked in the menu: picking it writes nothing, so no divider is recorded.
    if (mode === thread.permissionMode) return

    const previous = thread
    setBusy(true)
    onError(null)
    setNotice(null)
    // Optimistic, like the overrides: the menu closes on a name that is about to be right.
    onChange({ thread: { ...thread, permissionMode: mode }, agent })

    void setThreadPermissionMode(thread.id, mode).then(
      (switched) => {
        onChange({ thread: switched.thread, agent })
        setNotice(
          switched.autoApproved === 0
            ? null
            : `${String(switched.autoApproved)} waiting call${switched.autoApproved === 1 ? '' : 's'} ran unasked.`,
        )
        setBusy(false)
      },
      (failure: unknown) => {
        onChange({ thread: previous, agent })
        onError(failure instanceof Error ? failure.message : 'the permission mode could not be saved')
        setBusy(false)
      },
    )
  }

  const switchTo = (agentId: string): void => {
    const next = agents.find((candidate) => candidate.id === agentId)
    // The current agent is already checked in the menu: picking it writes nothing, so no divider is recorded.
    if (next === undefined || next.id === agent.id) return

    const previous = { thread, agent }
    setBusy(true)
    onError(null)
    // Optimistic, like the overrides: the menu closes on a name that is about to be right.
    onChange({ thread: { ...thread, agentId: next.id }, agent: next })

    void switchThreadAgent(thread.id, next.id).then(
      (switched) => {
        onChange({ thread: switched.thread, agent: next })
        const dropped = switched.clearedOverrides.map((key) => OVERRIDE_LABELS[key]).join(', ')
        onError(
          dropped === ''
            ? null
            : `This conversation’s ${dropped} setting no longer applies here, so it was cleared.`,
        )
        setBusy(false)
      },
      (failure: unknown) => {
        onChange(previous)
        onError(failure instanceof Error ? failure.message : 'the agent could not be switched')
        setBusy(false)
      },
    )
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="Conversation settings">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={`${triggerClass} ${thread.permissionMode === 'yolo' ? yoloTriggerClass : ''}`}
            aria-label={`Approvals: ${thread.permissionMode === 'yolo' ? 'YOLO' : 'Ask'} — ${thread.permissionMode === 'yolo' ? 'tool calls run without asking' : 'tool calls that need approval ask'}`}
            disabled={busy}
          >
            <span className="truncate font-medium">{thread.permissionMode === 'yolo' ? 'YOLO' : 'Ask'}</span>
            <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel>Approvals</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={thread.permissionMode} onValueChange={(next) => setMode(next === 'yolo' ? 'yolo' : 'ask')}>
            {PERMISSION_MODES.map((choice) => (
              <DropdownMenuRadioItem key={choice.mode} value={choice.mode} className="items-start">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{choice.label}</span>
                  <span className="text-xs whitespace-normal text-muted-foreground">{choice.hint}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={triggerClass} aria-label={`Agent: ${agent.name}`} disabled={busy}>
            <span className="truncate font-medium text-foreground">{agent.name}</span>
            <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>Agent</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={agent.id} onValueChange={switchTo}>
            {agents.map((candidate) => (
              <DropdownMenuRadioItem key={candidate.id} value={candidate.id} className="items-start">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{candidate.name}</span>
                  {candidate.description === '' ? null : (
                    <span className="text-xs text-muted-foreground">{candidate.description}</span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={triggerClass}
            aria-label={`Model and thinking: ${effectiveModelName}, ${effectiveThinking}`}
            disabled={busy}
          >
            <span className="truncate">{effectiveModelName}</span>
            <span aria-hidden className="shrink-0">·</span>
            <span className="shrink-0">{effectiveThinking}</span>
            <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel>Model</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={thread.overrides.modelId ?? AGENT_DEFAULT}
            onValueChange={(next) => change({ modelId: next === AGENT_DEFAULT ? null : next })}
          >
            <DropdownMenuRadioItem value={AGENT_DEFAULT}>
              <span className="truncate">Agent default ({defaultModelId})</span>
            </DropdownMenuRadioItem>
            {modelMissing ? (
              // Shown so the reader sees what is stored, and can pick another model: the backend would refuse a run.
              <DropdownMenuRadioItem value={thread.overrides.modelId ?? AGENT_DEFAULT}>
                <span className="truncate">{thread.overrides.modelId} (not allowed here)</span>
              </DropdownMenuRadioItem>
            ) : null}
            {choices.models.map((model) => (
              <DropdownMenuRadioItem key={model.id} value={model.id}>
                <span className="truncate">{model.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>

          <DropdownMenuSeparator />

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Thinking</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={thread.overrides.thinkingLevel ?? AGENT_DEFAULT}
                onValueChange={(next) => {
                  const level = THINKING_LEVELS.find((candidate) => candidate === next)
                  change({ thinkingLevel: level ?? null })
                }}
              >
                <DropdownMenuRadioItem value={AGENT_DEFAULT}>
                  Agent default ({agent.thinkingLevel})
                </DropdownMenuRadioItem>
                {THINKING_LEVELS.map((level) => (
                  <DropdownMenuRadioItem key={level} value={level}>
                    {level}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

        </DropdownMenuContent>
      </DropdownMenu>

      {notice === null ? null : <output className="text-xs text-muted-foreground">{notice}</output>}
    </div>
  )
}
