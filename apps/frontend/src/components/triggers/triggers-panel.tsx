import { useCallback, useEffect, useState } from 'react'

import { listGlobalAgents } from '../../lib/agent-api.ts'
import type { ChatAgent } from '../../lib/chat-api.ts'
import { listProjects } from '../../lib/project-api.ts'
import type { Project } from '../../lib/project-api.ts'
import {
  TRIGGER_KINDS,
  TRIGGER_KIND_LABEL,
  createTrigger,
  deleteTrigger,
  listTriggerRuns,
  listTriggers,
  updateTrigger,
  webhookUrl,
} from '../../lib/trigger-api.ts'
import type { Trigger, TriggerDraft, TriggerKind, TriggerRun, TriggerTarget } from '../../lib/trigger-api.ts'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'
import { Textarea } from '../ui/textarea.tsx'

/** What the editor holds while it is open. A string per field because that is what an input gives back. */
interface EditorState {
  readonly id: string | null
  readonly name: string
  readonly kind: TriggerKind
  readonly cron: string
  readonly timezone: string
  readonly repo: string
  readonly intervalMinutes: string
  readonly messageTemplate: string
  readonly target: TriggerTarget
  readonly threadId: string
  readonly projectId: string
  readonly agentId: string
  readonly enabled: boolean
}

const emptyEditor = (agentId: string): EditorState => ({
  id: null,
  name: '',
  kind: 'schedule',
  cron: '0 3 * * *',
  timezone: 'UTC',
  repo: '',
  intervalMinutes: '60',
  messageTemplate: '',
  target: 'new',
  threadId: '',
  projectId: '',
  agentId,
  enabled: false,
})

const editorOf = (trigger: Trigger): EditorState => ({
  id: trigger.id,
  name: trigger.name,
  kind: trigger.kind,
  cron: trigger.config['cron'] ?? '0 3 * * *',
  timezone: trigger.config['tz'] ?? 'UTC',
  repo: trigger.config['repo'] ?? '',
  intervalMinutes: trigger.config['intervalMinutes'] ?? '60',
  messageTemplate: trigger.messageTemplate,
  target: trigger.target,
  threadId: trigger.threadId ?? '',
  projectId: trigger.projectId ?? '',
  agentId: trigger.agentId,
  enabled: trigger.enabled,
})

/** The `config` a kind stores, flattened out of the editor's fields the same way the agent's own tool does it. */
const configOf = (editor: EditorState): Readonly<Record<string, string>> => {
  if (editor.kind === 'schedule') return { cron: editor.cron.trim(), tz: editor.timezone.trim() }
  if (editor.kind === 'poll') {
    return { source: 'github-releases', repo: editor.repo.trim(), intervalMinutes: editor.intervalMinutes.trim() }
  }

  return {}
}

const draftOf = (editor: EditorState): TriggerDraft => ({
  name: editor.name.trim(),
  kind: editor.kind,
  config: configOf(editor),
  messageTemplate: editor.messageTemplate,
  target: editor.target,
  ...(editor.target === 'append' && editor.threadId.trim() !== '' ? { threadId: editor.threadId.trim() } : {}),
  projectId: editor.projectId === '' ? null : editor.projectId,
  agentId: editor.agentId,
  enabled: editor.enabled,
})

const whenLabel = (iso: string): string => {
  const at = new Date(iso)

  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString()
}

const STATUS_CLASS: Readonly<Record<TriggerRun['status'], string>> = {
  queued: 'text-muted-foreground',
  running: 'text-foreground',
  ok: 'text-emerald-500',
  failed: 'text-destructive',
  skipped: 'text-amber-500',
}

/** What a trigger is waiting for, in the fewest words that still say it. */
const waitingOn = (trigger: Trigger): string => {
  if (trigger.kind === 'webhook') return trigger.hasSecret ? 'calls the webhook' : 'waiting for a secret'
  if (!trigger.enabled) return 'paused'
  if (trigger.nextDueAt === null) return 'not armed'

  return `next ${whenLabel(trigger.nextDueAt)}`
}

/** The fields one kind needs, and nothing else: a webhook has no schedule and a schedule has no repository. */
function KindFields({ editor, update }: { readonly editor: EditorState; readonly update: (patch: Partial<EditorState>) => void }) {
  if (editor.kind === 'schedule') {
    return (
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="trigger-cron">Cron</Label>
          <Input
            id="trigger-cron"
            value={editor.cron}
            placeholder="0 3 * * *"
            onChange={(event) => update({ cron: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="trigger-tz">Time zone</Label>
          <Input
            id="trigger-tz"
            value={editor.timezone}
            placeholder="UTC"
            onChange={(event) => update({ timezone: event.target.value })}
          />
        </div>
      </div>
    )
  }

  if (editor.kind === 'poll') {
    return (
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="trigger-repo">Repository</Label>
          <Input
            id="trigger-repo"
            value={editor.repo}
            placeholder="Tctcl/cake-harness"
            onChange={(event) => update({ repo: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="trigger-interval">Check every (minutes)</Label>
          <Input
            id="trigger-interval"
            value={editor.intervalMinutes}
            onChange={(event) => update({ intervalMinutes: event.target.value })}
          />
        </div>
      </div>
    )
  }

  return (
    <p className="text-xs text-muted-foreground">
      GitHub (or anything else that can sign a POST) delivers to this trigger's URL. A delivery that does not carry the
      trigger's secret is refused.
    </p>
  )
}

/** The editor, one per open trigger: what it is called, what it watches, what it says, and as which agent. */
function TriggerEditor({
  editor,
  projects,
  agents,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  readonly editor: EditorState
  readonly projects: readonly Project[]
  readonly agents: readonly ChatAgent[]
  readonly busy: boolean
  readonly onChange: (patch: Partial<EditorState>) => void
  readonly onSave: () => void
  readonly onCancel: () => void
}) {
  return (
    <form
      aria-label={editor.id === null ? 'New trigger' : `Edit ${editor.name}`}
      className="flex flex-col gap-2 border-b border-border/60 px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSave()
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="trigger-name">Name</Label>
        <Input
          id="trigger-name"
          value={editor.name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="trigger-kind">Kind</Label>
          <select
            id="trigger-kind"
            className="h-8 rounded-md border border-input bg-transparent px-2 text-xs"
            value={editor.kind}
            onChange={(event) => onChange({ kind: event.target.value as TriggerKind })}
          >
            {TRIGGER_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {TRIGGER_KIND_LABEL[kind]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="trigger-agent">Agent</Label>
          <select
            id="trigger-agent"
            className="h-8 rounded-md border border-input bg-transparent px-2 text-xs"
            value={editor.agentId}
            onChange={(event) => onChange({ agentId: event.target.value })}
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="trigger-project">Project</Label>
        <select
          id="trigger-project"
          className="h-8 rounded-md border border-input bg-transparent px-2 text-xs"
          value={editor.projectId}
          onChange={(event) => onChange({ projectId: event.target.value })}
        >
          <option value="">No project</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </div>

      <KindFields editor={editor} update={onChange} />

      <div className="flex flex-col gap-1">
        <Label htmlFor="trigger-message">Message</Label>
        <Textarea
          id="trigger-message"
          rows={3}
          value={editor.messageTemplate}
          placeholder="{{action}} on {{repo}}: {{title}}"
          onChange={(event) => onChange({ messageTemplate: event.target.value })}
        />
        <p className="text-[11px] text-muted-foreground">
          Template fields: {'{{eventType}} {{action}} {{repo}} {{sender}} {{ref}} {{title}} {{url}} {{project}} {{folder}}'}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="trigger-target">Conversation</Label>
          <select
            id="trigger-target"
            className="h-8 rounded-md border border-input bg-transparent px-2 text-xs"
            value={editor.target}
            onChange={(event) => onChange({ target: event.target.value as TriggerTarget })}
          >
            <option value="new">A new one each time</option>
            <option value="append">Append to a thread</option>
          </select>
        </div>
        {editor.target === 'append' ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="trigger-thread">Thread id</Label>
            <Input
              id="trigger-thread"
              value={editor.threadId}
              onChange={(event) => onChange({ threadId: event.target.value })}
            />
          </div>
        ) : null}
      </div>

      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={editor.enabled}
          onChange={(event) => onChange({ enabled: event.target.checked })}
        />
        Enabled
      </label>

      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || editor.name.trim() === '' || editor.agentId === ''}>
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

/** The runs of one trigger, newest first: what fired it, what happened, and the reason when it did not go well. */
function RunHistory({ runs }: { readonly runs: readonly TriggerRun[] }) {
  if (runs.length === 0) return <p className="px-3 py-1 text-[11px] text-muted-foreground">Nothing has fired yet.</p>

  return (
    <ul aria-label="Run history" className="flex flex-col gap-1 px-3 py-1">
      {runs.map((run) => (
        <li key={run.id} className="flex min-w-0 flex-col text-[11px]">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className={STATUS_CLASS[run.status]}>{run.status}</span>
            <span className="truncate text-muted-foreground">{run.summary}</span>
            <span className="ml-auto shrink-0 text-muted-foreground">{whenLabel(run.startedAt)}</span>
          </span>
          {run.error === null ? null : <span className="text-destructive">{run.error}</span>}
        </li>
      ))}
    </ul>
  )
}

/**
 * The Triggers tab: every trigger the owner has, one editor, and the history of whatever is selected.
 *
 * A trigger is owner-level, like a global agent: the list is not scoped by the open conversation. Its project decides
 * where its conversations run, which is stated in the row rather than here.
 */
export function TriggersPanel({ workspaceId }: { readonly workspaceId: string | null }) {
  const [triggers, setTriggers] = useState<readonly Trigger[]>([])
  const [projects, setProjects] = useState<readonly Project[]>([])
  const [agents, setAgents] = useState<readonly ChatAgent[]>([])
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [openRuns, setOpenRuns] = useState<readonly string[]>([])
  const [runs, setRuns] = useState<Readonly<Record<string, readonly TriggerRun[]>>>({})
  const [secret, setSecret] = useState<{ readonly id: string; readonly value: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    setTriggers(await listTriggers())
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const [nextAgents, nextProjects] = await Promise.all([
          listGlobalAgents(),
          workspaceId === null ? Promise.resolve<Project[]>([]) : listProjects(workspaceId),
        ])
        setAgents(nextAgents)
        setProjects(nextProjects)
        await reload()
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    })()
  }, [reload, workspaceId])

  const projectName = (id: string | null): string =>
    id === null ? 'No project' : projects.find((project) => project.id === id)?.name ?? 'A project'

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const save = async (state: EditorState): Promise<void> =>
    run(async () => {
      const draft = draftOf(state)
      const saved = state.id === null ? await createTrigger(draft) : await updateTrigger(state.id, draft)
      if (saved.secret !== undefined) setSecret({ id: saved.id, value: saved.secret })
      setEditor(null)
      await reload()
    })

  const toggle = async (trigger: Trigger): Promise<void> =>
    run(async () => {
      await updateTrigger(trigger.id, { ...draftOf(editorOf(trigger)), enabled: !trigger.enabled })
      await reload()
    })

  const history = async (trigger: Trigger): Promise<void> =>
    run(async () => {
      const listed = await listTriggerRuns(trigger.id)
      setRuns((current) => ({ ...current, [trigger.id]: listed }))
      setOpenRuns((current) =>
        current.includes(trigger.id) ? current.filter((id) => id !== trigger.id) : [...current, trigger.id],
      )
    })

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 py-2">
        <p className="text-xs font-medium">Triggers</p>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={busy || agents.length === 0}
          onClick={() => setEditor(emptyEditor(agents[0]?.id ?? ''))}
        >
          New trigger
        </Button>
      </div>

      {error === null ? null : (
        <p role="alert" className="px-3 py-1 text-xs text-destructive">
          {error}
        </p>
      )}

      {secret === null ? null : (
        <output className="mx-3 mb-2 flex flex-col gap-1 rounded-md border border-amber-500/40 p-2 text-[11px]">
          <p className="text-amber-500">Copy the secret now: it is shown once and never again.</p>
          <code className="break-all">{secret.value}</code>
          <code className="break-all text-muted-foreground">{webhookUrl(secret.id)}</code>
        </output>
      )}

      {editor === null ? null : (
        <TriggerEditor
          editor={editor}
          projects={projects}
          agents={agents}
          busy={busy}
          onChange={(patch) => setEditor((current) => (current === null ? null : { ...current, ...patch }))}
          onSave={() => void save(editor)}
          onCancel={() => setEditor(null)}
        />
      )}

      {triggers.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          No triggers yet. A trigger puts a message into a conversation when something happens: a webhook delivery, a
          schedule, or a release.
        </p>
      ) : null}

      <ul className="flex min-h-0 flex-col divide-y divide-border/60 overflow-y-auto">
        {triggers.map((trigger) => (
          <li key={trigger.id} className="flex flex-col">
            <div className="flex min-w-0 flex-col gap-1 px-3 py-2">
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate text-xs">{trigger.name}</span>
                <Badge variant="secondary">{TRIGGER_KIND_LABEL[trigger.kind]}</Badge>
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {trigger.agentName ?? 'Agent'}
                </span>
              </span>
              <span className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-muted-foreground">
                <span className="truncate">{projectName(trigger.projectId)}</span>
                <span className="ml-auto shrink-0">{waitingOn(trigger)}</span>
              </span>
              <span className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void toggle(trigger)}
                >
                  {trigger.enabled ? 'Disable' : 'Enable'}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void history(trigger)}>
                  History
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditor(editorOf(trigger))}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await deleteTrigger(trigger.id)
                      await reload()
                    })
                  }
                >
                  Delete
                </Button>
              </span>
            </div>
            {openRuns.includes(trigger.id) ? <RunHistory runs={runs[trigger.id] ?? []} /> : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
