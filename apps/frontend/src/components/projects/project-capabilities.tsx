import { useEffect, useState } from 'react'

import type { AgentDraft } from '../../lib/agent-api.ts'
import type { ChatAgent, WorkspaceSummary } from '../../lib/chat-api.ts'
import { listProviderModels } from '../../lib/provider-api.ts'
import type { OverrideKind, ProjectCapabilities, ProjectMcpRow } from '../../lib/project-overrides-api.ts'
import {
  createProjectAgent,
  createProjectServer,
  createProjectSkill,
  readProjectAgent,
  readProjectCapabilities,
  setProjectAgentArchived,
  setProjectExclusion,
  setProjectMcpAuth,
  updateProjectAgent,
} from '../../lib/project-overrides-api.ts'
import { choicesOf } from '../../lib/workspace-choices.ts'
import type { Choices } from '../../lib/workspace-choices.ts'
import { NEW_SELECTION } from '../layout/master-detail.tsx'
import type { ProfileEditorDraft } from '../workspaces/profile-editor.tsx'
import { ProfileEditor } from '../workspaces/profile-editor.tsx'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'
import { Spinner } from '../ui/spinner.tsx'

const messageOf = (failure: unknown, fallback: string): string => (failure instanceof Error ? failure.message : fallback)

/**
 * One project's read of the shared catalogue, reloaded after every write.
 *
 * The write helpers here all answer with a new read rather than patching local state: the server decides what an
 * exclusion or a new row means for the list, and this page is the only place that has to agree with it.
 */
const useCapabilities = (projectId: string) => {
  const [data, setData] = useState<ProjectCapabilities | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void readProjectCapabilities(projectId).then(
      (capabilities) => {
        if (cancelled) return
        setData(capabilities)
        setError(null)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the project’s catalogue failed to load'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [projectId, nonce])

  const reload = (): void => setNonce((value) => value + 1)

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await work()
      setError(null)
      reload()
    } catch (failure) {
      setError(messageOf(failure, 'that change did not save'))
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (kind: OverrideKind, itemId: string, excluded: boolean): Promise<void> => {
    await run(async () => await setProjectExclusion(projectId, kind, itemId, excluded))
  }

  return { data, error, busy, run, toggle, reload }
}

/** The heading of one tab: what it lists, and why a shared row can be off without being gone. */
function PaneHeading({ title, children }: { readonly title: string; readonly children: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="text-xs text-muted-foreground">{children}</p>
    </div>
  )
}

function Failure({ error }: { readonly error: string | null }) {
  return error === null ? null : (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  )
}

interface RowProps {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly owned: boolean
  readonly excluded: boolean
  readonly busy: boolean
  readonly onToggle: (excluded: boolean) => void
  /** Extra controls this row's tab adds beside the toggle. */
  readonly children?: React.ReactNode
}

/** One catalog row: what it is, whether this project owns it, and the toggle that hides or offers it again. */
function CapabilityRow({ id, name, description, owned, excluded, busy, onToggle, children }: RowProps) {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5" data-row={id}>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{name}</span>
        {description === '' ? null : <span className="truncate text-xs text-muted-foreground">{description}</span>}
      </div>
      <Badge variant={owned ? 'default' : 'secondary'} className="shrink-0 text-[10px]">
        {owned ? 'This project' : 'Shared'}
      </Badge>
      {children}
      <Button
        variant={excluded ? 'outline' : 'ghost'}
        size="sm"
        disabled={busy}
        aria-pressed={!excluded}
        onClick={() => onToggle(!excluded)}
      >
        {excluded ? 'Hidden — offer again' : 'Offered'}
      </Button>
    </li>
  )
}

/**
 * The Agents tab: every profile a thread in this project may pick, the project's own editable in place, and the shared
 * ones switchable. A thread filed under no project still sees the shared rows, which is why hiding one here is an
 * exclusion of this project and not an edit of the profile.
 */
export function ProjectAgentsPane({
  projectId,
  workspace,
  onOpenProviders,
}: {
  readonly projectId: string
  readonly workspace: WorkspaceSummary
  readonly onOpenProviders: () => void
}) {
  const { data, error, busy, toggle, reload } = useCapabilities(projectId)
  const [choices, setChoices] = useState<Choices | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [editable, setEditable] = useState<ChatAgent | null>(null)

  // The editor needs the models before it can open, and only a project's own row is ever opened in it.
  useEffect(() => {
    if (editing === null) return
    let cancelled = false
    void Promise.all([listProviderModels(), editing === NEW_SELECTION ? null : readProjectAgent(projectId, editing)]).then(
      ([models, agent]) => {
        if (cancelled) return
        setChoices(choicesOf(models))
        setEditable(agent)
      },
      (failure: unknown) => {
        if (!cancelled) setEditing(null)
        void failure
      },
    )

    return () => {
      cancelled = true
    }
  }, [editing, projectId])

  if (data === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        {error === null ? (
          <>
            <Spinner /> Loading agents…
          </>
        ) : (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </p>
    )
  }

  if (editing !== null && choices !== null) {
    const save = async (draft: ProfileEditorDraft): Promise<string> => {
      const agent: AgentDraft = {
        name: draft.name,
        description: draft.description,
        allowAll: draft.allowAll,
        systemPromptAppend: draft.systemPromptAppend,
        instructions: draft.instructions,
        credentialId: draft.credentialId,
        modelId: draft.modelId,
        thinkingLevel: draft.thinkingLevel,
        approvalPolicy: draft.approvalPolicy,
      }
      const saved =
        editable === null
          ? await createProjectAgent(projectId, agent)
          : await updateProjectAgent(projectId, editable.id, agent)
      setEditing(saved.id)
      setEditable(saved)
      reload()

      return saved.id
    }

    return (
      <ProfileEditor
        kind="agent"
        profile={editable ?? undefined}
        workspace={workspace}
        choices={choices}
        callableAgents={[]}
        delegatesTo={[]}
        onOpenProviders={onOpenProviders}
        onDone={() => {
          setEditing(null)
          reload()
        }}
        onSave={save}
        onArchive={async () => {
          if (editable === null) return
          await setProjectAgentArchived(projectId, editable.id, true)
          setEditing(null)
          reload()
        }}
      />
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <PaneHeading title="Agents">
        Every profile a conversation here may pick. A shared one is offered everywhere until a project hides it; a
        project&rsquo;s own exists only here.
      </PaneHeading>
      <Failure error={error} />
      <ul className="flex flex-col gap-1">
        {data.agents.map((agent) => (
          <CapabilityRow
            key={agent.id}
            id={agent.id}
            name={agent.name}
            description={agent.description}
            owned={agent.owned}
            excluded={agent.excluded}
            busy={busy}
            onToggle={(excluded) => {
              if (agent.owned) {
                setEditing(agent.id)
                return
              }
              void toggle('agents', agent.id, excluded)
            }}
          >
            {agent.owned ? (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(agent.id)}>
                Edit
              </Button>
            ) : null}
          </CapabilityRow>
        ))}
        {data.agents.length === 0 ? (
          <li className="text-xs text-muted-foreground">No agents yet.</li>
        ) : null}
      </ul>
      <div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(NEW_SELECTION)}>
          New agent
        </Button>
      </div>
    </div>
  )
}

/** The Skills tab: the shared skills the owner wrote, minus this project's exclusions, plus the project's own. */
export function ProjectSkillsPane({ projectId }: { readonly projectId: string }) {
  const { data, error, busy, run, toggle } = useCapabilities(projectId)
  const [name, setName] = useState('')

  if (data === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        {error === null ? (
          <>
            <Spinner /> Loading skills…
          </>
        ) : (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <PaneHeading title="Skills">
        What the agent may read here. Hiding a skill takes it out of this project&rsquo;s offer; the grant an agent
        carries stays as it is, and comes back when the skill is offered again.
      </PaneHeading>
      <Failure error={error} />
      <ul className="flex flex-col gap-1">
        {data.skills.map((skill) => (
          <CapabilityRow
            key={skill.id}
            id={skill.id}
            name={skill.name}
            description={skill.description}
            owned={skill.owned}
            excluded={skill.excluded}
            busy={busy}
            onToggle={(excluded) => void toggle('skills', skill.id, excluded)}
          />
        ))}
        {data.skills.length === 0 ? <li className="text-xs text-muted-foreground">No skills yet.</li> : null}
      </ul>
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void run(async () => {
            await createProjectSkill(projectId, { name })
            setName('')
          })
        }}
      >
        <div className="flex flex-1 flex-col gap-1">
          <Label htmlFor="project-skill-name">New skill</Label>
          <Input
            id="project-skill-name"
            value={name}
            required
            placeholder="deploy-checklist"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={busy}>
          Add skill
        </Button>
      </form>
    </div>
  )
}

/** One server's "Use auth" select: which of its auth methods this project's runs pick when the agent names none. */
function AuthChoice({
  server,
  busy,
  onPick,
}: {
  readonly server: ProjectMcpRow
  readonly busy: boolean
  readonly onPick: (authId: string | null) => void
}) {
  if (server.auths.length === 0) return null

  return (
    <select
      aria-label={`Auth of ${server.name} in this project`}
      className="h-7 rounded-lg border border-input bg-transparent px-2 text-xs"
      value={server.authId ?? ''}
      disabled={busy}
      onChange={(event) => onPick(event.target.value === '' ? null : event.target.value)}
    >
      <option value="">Workspace default</option>
      {server.auths.map((auth) => (
        <option key={auth.id} value={auth.id}>
          {auth.label}
        </option>
      ))}
    </select>
  )
}

/** The MCP tab: the servers this project's runs may reach, which auth each uses here, and the project's own servers. */
export function ProjectMcpPane({ projectId }: { readonly projectId: string }) {
  const { data, error, busy, run, toggle } = useCapabilities(projectId)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')

  if (data === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        {error === null ? (
          <>
            <Spinner /> Loading MCP servers…
          </>
        ) : (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <PaneHeading title="MCP servers">
        Reached by this project&rsquo;s runs. A hidden server is still granted to the agents that name it — they are told
        it is unavailable rather than losing it — and its auth can differ from the workspace&rsquo;s default
        here.
      </PaneHeading>
      <Failure error={error} />
      <ul className="flex flex-col gap-1">
        {data.mcp.map((server) => (
          <CapabilityRow
            key={server.id}
            id={server.id}
            name={server.name}
            description={server.description}
            owned={server.owned}
            excluded={server.excluded}
            busy={busy}
            onToggle={(excluded) => void toggle('mcp', server.id, excluded)}
          >
            <Badge variant="outline" className="text-[10px]">
              {server.transport}
            </Badge>
            <AuthChoice
              server={server}
              busy={busy}
              onPick={(authId) => {
                void run(async () => await setProjectMcpAuth(projectId, server.id, authId))
              }}
            />
          </CapabilityRow>
        ))}
        {data.mcp.length === 0 ? <li className="text-xs text-muted-foreground">No MCP servers yet.</li> : null}
      </ul>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void run(async () => {
            await createProjectServer(projectId, { name, transport: 'http', url })
            setName('')
            setUrl('')
          })
        }}
      >
        <div className="flex flex-1 flex-col gap-1">
          <Label htmlFor="project-server-name">New server</Label>
          <Input
            id="project-server-name"
            value={name}
            required
            placeholder="chord-docs"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="flex flex-1 flex-col gap-1">
          <Label htmlFor="project-server-url">URL</Label>
          <Input
            id="project-server-url"
            value={url}
            required
            placeholder="https://mcp.example.com"
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={busy}>
          Add server
        </Button>
      </form>
    </div>
  )
}
