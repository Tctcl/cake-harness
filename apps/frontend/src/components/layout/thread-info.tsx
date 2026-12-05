import { PencilIcon } from 'lucide-react'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

import type { ChatAgent, ChatThread } from '../../lib/chat-api.ts'
import { listAgents, renameThread } from '../../lib/chat-api.ts'
import type { ChatAgentGrants } from '../../lib/capability-api.ts'
import { getAgentGrants } from '../../lib/capability-api.ts'
import { agentMcpApi } from '../../lib/mcp-api.ts'
import type { ProviderAccount } from '../../lib/provider-api.ts'
import { listAccounts } from '../../lib/provider-api.ts'
import { providerLabelOf } from '../../lib/provider-label.ts'
import { snapshotOf, subscribeToThread } from '../../lib/chat-store.ts'
import type { DevEnvironment } from '../../lib/environment-api.ts'
import { getEnvironment } from '../../lib/environment-api.ts'
import type { Project } from '../../lib/project-api.ts'
import { Input } from '../ui/input.tsx'
import { ArtifactList } from './artifact-list.tsx'
import { EnvironmentCard } from './environment-card.tsx'
import { InfoSection, SectionRule } from './info-section.tsx'
import { SnapshotList } from './snapshot-list.tsx'
import { SshCard } from './ssh-card.tsx'

type ThreadInfoSidebarProps = {
  thread: ChatThread | null
  project: Project | null
  /** Where this conversation runs, resolved by the shell: its project's environment, or the one it named itself. */
  environmentId: string | null
  /** The renamed conversation, so the list beside the chat shows the new name without a reload. */
  onRenamed: (thread: ChatThread) => void
}

/** A labelled line of the info panel; the value is allowed to wrap so a long model id stays readable. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  )
}

/**
 * The conversation's name, and the way to change it. It lives here because there is no bar above the chat to hold it:
 * the panel is where everything about the open conversation is, its name included.
 */
function TitleField({ thread, onRenamed }: { thread: ChatThread; onRenamed: (thread: ChatThread) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  function save() {
    const next = draft.trim()
    setEditing(false)
    void renameThread(thread.id, next === '' ? null : next).then(onRenamed, (failure: unknown) => {
      setError(failure instanceof Error ? failure.message : 'the title could not be saved')
    })
  }

  if (editing) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <Input
          aria-label="Conversation title"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setEditing(false)
          }}
        />
      </form>
    )
  }

  return (
    <>
      <button
        type="button"
        className="group flex min-w-0 items-center gap-1 text-left"
        aria-label="Rename conversation"
        onClick={() => {
          setDraft(thread.title ?? '')
          setEditing(true)
        }}
      >
        <span className="truncate text-sm font-medium">{thread.title ?? 'Untitled conversation'}</span>
        <PencilIcon className="size-3 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
      </button>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  )
}

function Counts({ grants, mcp }: { grants: ChatAgentGrants | null; mcp: number | null }) {
  if (grants === null) return <span className="text-sm text-muted-foreground">—</span>

  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
      <span>{grants.tools.length} tools</span>
      <span>{mcp ?? 0} MCP</span>
      <span>{grants.skills.length} skills</span>
    </span>
  )
}

/**
 * Everything about the open conversation's surroundings: its name, its project, the agent answering it with the
 * capabilities the agent actually carries, and the container it works in. What the conversation carries in its context
 * and what it has spent is the Insights tab's, so nothing here repeats a figure.
 */
export function ThreadInfoSidebar({ thread, project, environmentId, onRenamed }: ThreadInfoSidebarProps) {
  const threadId = thread?.id ?? null
  const subscribe = useCallback(
    (listener: () => void) => (threadId === null ? () => {} : subscribeToThread(threadId, listener)),
    [threadId],
  )
  const read = useCallback(() => snapshotOf(threadId), [threadId])
  const state = useSyncExternalStore(subscribe, read)

  const [agents, setAgents] = useState<ChatAgent[]>([])
  const [grants, setGrants] = useState<ChatAgentGrants | null>(null)
  // MCP grants name an auth as well as a server, so they are read from their own route; only the count is shown here.
  const [mcpCount, setMcpCount] = useState<number | null>(null)
  // A run reports the account's runtime id; the panel names the account instead. A failure leaves the raw id in place.
  const [accounts, setAccounts] = useState<readonly ProviderAccount[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void listAccounts().then(
      (loaded) => {
        if (!cancelled) setAccounts(loaded)
      },
      () => {
        if (!cancelled) setAccounts([])
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  // The agents offered to this conversation are its project's: the project's own rows and the global ones it kept.
  const projectId = thread?.projectId ?? null

  useEffect(() => {
    let cancelled = false
    void listAgents(projectId).then(
      (loaded) => {
        if (!cancelled) setAgents(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'agents failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [projectId])

  // Grants are ids on the agent; the panel only counts them, so a failure leaves the line blank rather than an error.
  const agentId = thread?.agentId ?? null

  // The container this conversation runs in, which the shell resolved from its project or from its own environment.
  const [environment, setEnvironment] = useState<DevEnvironment | null>(null)

  useEffect(() => {
    if (environmentId === null) return

    let cancelled = false
    void getEnvironment(environmentId).then(
      (loaded) => {
        if (!cancelled) setEnvironment(loaded)
      },
      () => {
        if (!cancelled) setEnvironment(null)
      },
    )

    return () => {
      cancelled = true
    }
  }, [environmentId])

  useEffect(() => {
    if (agentId === null) return

    let cancelled = false
    void getAgentGrants(agentId).then(
      (loaded) => {
        if (!cancelled) setGrants(loaded)
      },
      () => {
        if (!cancelled) setGrants(null)
      },
    )
    void agentMcpApi.list(agentId).then(
      (loaded) => {
        if (!cancelled) setMcpCount(loaded.length)
      },
      () => {
        if (!cancelled) setMcpCount(null)
      },
    )

    return () => {
      cancelled = true
    }
  }, [agentId])

  if (thread === null) {
    return <p className="px-2 text-xs text-muted-foreground">No conversation selected.</p>
  }

  const agent = agents.find((candidate) => candidate.id === thread.agentId) ?? null
  // A reading for another environment is not this conversation's: the shell may have moved on before it arrived.
  const place = environment !== null && environment.id === environmentId ? environment : null
  const running = state.delegations.filter((delegation) => delegation.status === 'running').length

  return (
    <div className="flex flex-col gap-3">
      <InfoSection title="Conversation">
        <TitleField thread={thread} onRenamed={onRenamed} />
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium break-words">{project?.name ?? 'No project'}</span>
          <span className="text-xs text-muted-foreground">Project</span>
        </div>

        <dl className="flex flex-col gap-3">
          <Field label="Agent">{agent?.name ?? 'Unknown agent'}</Field>
          {agent === null || agent.description === '' ? null : (
            <p className="text-xs text-muted-foreground">{agent.description}</p>
          )}
          {agent === null ? null : (
            <>
              <Field label="Access">
                {agent.allowAll ? 'Everything the project allows' : 'A selection within the project'}
              </Field>
              <Field label="Granted">
                <Counts grants={grants} mcp={mcpCount} />
              </Field>
            </>
          )}
          <Field label="Model">{state.run?.model ?? 'Not run yet'}</Field>
          <Field label="Provider">
            {state.run === null || state.run === undefined ? '—' : providerLabelOf(state.run.provider, accounts)}
          </Field>
          <Field label="Thinking">{state.run?.thinkingLevel ?? 'Off'}</Field>
          <Field label="Sub agents">
            {state.delegations.length === 0
              ? 'None yet'
              : `${running} of ${state.delegations.length} running`}
          </Field>
        </dl>
      </InfoSection>

      <SectionRule />

      {/* The files this conversation collected: a copy stays here even after the container that made it is gone. */}
      <InfoSection title="Artifacts">
        <ArtifactList threadId={thread.id} />
      </InfoSection>

      {place === null ? null : (
        <>
          <SectionRule />

          {/* A conversation with no environment has no work tree, so there is nothing to snapshot. */}
          <InfoSection title="Snapshots" startClosed>
            <SnapshotList threadId={thread.id} />
          </InfoSection>
        </>
      )}

      <SectionRule />

      <InfoSection title="Environment">
        {place === null ? (
          <p className="text-xs text-muted-foreground">
            This conversation runs in no environment: only environment-free tools work here.
          </p>
        ) : (
          <EnvironmentCard environment={place} onChanged={setEnvironment} />
        )}
      </InfoSection>

      {place === null ? null : (
        <>
          <SectionRule />
          <InfoSection title="SSH">
            <SshCard environmentId={place.id} />
          </InfoSection>
        </>
      )}

      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export { Field as ThreadInfoField }
