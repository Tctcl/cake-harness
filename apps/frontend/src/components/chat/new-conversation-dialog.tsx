import { useEffect, useState } from 'react'

import type { ChatAgent } from '../../lib/chat-api.ts'
import { DEFAULT_MODEL_ID, listAgents } from '../../lib/chat-api.ts'
import type { EnvironmentListing } from '../../lib/environment-api.ts'
import { listEnvironments } from '../../lib/environment-api.ts'
import type { Project } from '../../lib/project-api.ts'
import { Button } from '../ui/button.tsx'
import { Spinner } from '../ui/spinner.tsx'

const selectClass =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30'

/** What the dialog answers: which project the conversation is about, who answers, and where it runs when it has none. */
export interface NewConversation {
  readonly projectId: string | null
  readonly agentId: string | undefined
  /** Only meaningful without a project: a project decides the place for its own conversations. */
  readonly environmentId: string | null
}

/**
 * The one dialog that starts a conversation.
 *
 * It asks the three things a conversation needs, in the order they narrow each other: the project, which decides the
 * folder and the place it runs, then the agent, and — only for a conversation with no project, because a project answers
 * it for its own — where it runs. Agents are listed as the backend offers them for that project: the project's own rows
 * plus every global one it has not excluded.
 */
export function NewConversationDialog({
  projects,
  initialProjectId,
  onStart,
  onOpenProjectSettings,
  onCancel,
}: {
  readonly projects: readonly Project[]
  /** The group whose + was clicked; its project is preselected, and `null` preselects "No project". */
  readonly initialProjectId: string | null
  readonly onStart: (choice: NewConversation) => void
  /** Opens the chosen project's page on its Settings tab, where the environment a project runs in is chosen. */
  readonly onOpenProjectSettings: (projectId: string) => void
  readonly onCancel: () => void
}) {
  const [projectId, setProjectId] = useState<string | null>(initialProjectId)
  const [agents, setAgents] = useState<readonly ChatAgent[] | null>(null)
  const [agentId, setAgentId] = useState<string | null>(null)
  const [environments, setEnvironments] = useState<readonly EnvironmentListing[] | null>(null)
  const [environmentId, setEnvironmentId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // The agents belong to the project: choosing another one reads its list again. The previous choice is dropped by the
  // select itself, because an agent of one project is not an agent of the next.
  useEffect(() => {
    let cancelled = false
    void listAgents(projectId).then(
      (loaded) => {
        if (cancelled) return
        setAgents(loaded)
        setAgentId(loaded.length === 1 ? (loaded[0]?.id ?? null) : null)
      },
      (failure: unknown) => {
        if (cancelled) return
        setError(failure instanceof Error ? failure.message : 'the agents failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [projectId])

  // The environments are only read when they are asked for: a project's conversations never see this list.
  useEffect(() => {
    if (projectId !== null || environments !== null) return
    let cancelled = false
    void listEnvironments().then(
      (loaded) => {
        if (!cancelled) setEnvironments(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) {
          setError(failure instanceof Error ? failure.message : 'the environments failed to load')
        }
      },
    )

    return () => {
      cancelled = true
    }
  }, [projectId, environments])

  const chosen = projects.find((project) => project.id === projectId)
  // A project names the place its conversations run in, and may name none: then they get no container at all, which the
  // person starting one has to be told before it answers without a shell.
  const nowhere = chosen !== undefined && chosen.environmentId === null
  const ready = agents !== null && (agents.length <= 1 || agentId !== null) && (projectId !== null || environments !== null)

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="presentation">
      <dialog
        open
        aria-label="New conversation"
        className="static m-0 flex w-full max-w-md flex-col gap-3 rounded-lg border bg-background p-4 text-foreground shadow-lg"
      >
        <h2 className="font-medium">New conversation</h2>

        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="new-conversation-project">
            Project
          </label>
          <select
            id="new-conversation-project"
            className={selectClass}
            value={projectId ?? ''}
            onChange={(event) => {
              setProjectId(event.target.value === '' ? null : event.target.value)
              setAgents(null)
              setAgentId(null)
            }}
          >
            <option value="">No project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>

        {nowhere ? (
          <div className="flex flex-col gap-2 rounded-md border border-dashed p-3 text-sm">
            <p className="text-muted-foreground">
              {chosen.name} has no environment, so this conversation runs with no container: no shell, no files and no
              git.
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="w-fit"
              onClick={() => onOpenProjectSettings(chosen.id)}
            >
              Open {chosen.name} settings
            </Button>
          </div>
        ) : null}

        {projectId === null ? (
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="new-conversation-run-in">
              Run in
            </label>
            {environments === null ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner /> Loading environments…
              </p>
            ) : (
              <select
                id="new-conversation-run-in"
                className={selectClass}
                value={environmentId ?? ''}
                onChange={(event) => setEnvironmentId(event.target.value === '' ? null : event.target.value)}
              >
                <option value="">Nowhere (no container)</option>
                {environments.map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.name} — {environment.folder}
                  </option>
                ))}
              </select>
            )}
          </div>
        ) : null}

        <section aria-label="Agent" className="flex flex-col gap-1">
          <h3 className="text-xs font-medium text-muted-foreground">Agent</h3>
          {agents === null ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner /> Loading agents…
            </p>
          ) : agents.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No agent is available{chosen === undefined ? '' : ` to ${chosen.name}`} yet: create one in Settings →
              Agents, or enable it for this project.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {agents.map((agent) => (
                <li key={agent.id}>
                  <button
                    type="button"
                    aria-pressed={agentId === agent.id}
                    onClick={() => setAgentId(agent.id)}
                    className={`flex w-full flex-col items-start gap-0.5 rounded-md border p-2 text-left text-sm hover:bg-muted/50 ${
                      agentId === agent.id ? 'border-foreground' : ''
                    }`}
                  >
                    <span className="font-medium">{agent.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {agent.projectId === null ? 'Global' : 'This project'} · {agent.modelId ?? DEFAULT_MODEL_ID} ·
                      thinking {agent.thinkingLevel}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!ready}
            onClick={() =>
              onStart({
                projectId,
                agentId: agentId ?? undefined,
                environmentId: projectId === null ? environmentId : null,
              })
            }
          >
            Start
          </Button>
        </div>
      </dialog>
    </div>
  )
}
