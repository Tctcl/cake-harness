import { useEffect, useState } from 'react'

import type { AgentDraft } from '../../lib/agent-api.ts'
import {
  createGlobalAgent,
  deleteGlobalAgent,
  listGlobalAgents,
  setGlobalAgentArchived,
  updateGlobalAgent,
} from '../../lib/agent-api.ts'
import type { ChatAgent } from '../../lib/chat-api.ts'
import { listProviderModels } from '../../lib/provider-api.ts'
import {
  createGlobalSubagent,
  deleteGlobalSubagent,
  listGlobalSubagents,
  setGlobalSubagentArchived,
  updateGlobalSubagent,
} from '../../lib/subagent-api.ts'
import type { ChatSubagent, SubagentDraft } from '../../lib/subagent-api.ts'
import { choicesOf } from '../../lib/workspace-choices.ts'
import type { Choices } from '../../lib/workspace-choices.ts'
import { MasterDetail } from '../layout/master-detail.tsx'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Spinner } from '../ui/spinner.tsx'
import type { ProfileEditorDraft, ProfileKind } from '../workspaces/profile-editor.tsx'
import { ProfileEditor } from '../workspaces/profile-editor.tsx'

interface Data {
  readonly agents: readonly ChatAgent[]
  readonly archivedAgents: readonly ChatAgent[]
  readonly subagents: readonly ChatSubagent[]
  readonly archivedSubagents: readonly ChatSubagent[]
  readonly choices: Choices
}

const messageOf = (failure: unknown, fallback: string): string => (failure instanceof Error ? failure.message : fallback)

/**
 * The install's own profiles: Build, Plan and Explore are seeded once per owner and visible in every workspace, and a
 * global profile a person adds is the same shape. Editing here changes it everywhere, which is why a workspace's tab
 * shows these read-only: there is one copy, so there is one place to edit it.
 */
export function GlobalAgentsSection({ onOpenProviders }: { readonly onOpenProviders: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [kind, setKind] = useState<ProfileKind>('agent')
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [loaded, setLoaded] = useState(0)

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      listGlobalAgents(),
      listGlobalAgents(true),
      listGlobalSubagents(),
      listGlobalSubagents(true),
      listProviderModels(),
    ]).then(
      ([agents, archivedAgents, subagents, archivedSubagents, models]) => {
        if (cancelled) return
        setData({ agents, archivedAgents, subagents, archivedSubagents, choices: choicesOf(models) })
        setError(null)
        setLoaded((value) => value + 1)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the global profiles failed to load'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [nonce])

  const reload = (): void => setNonce((value) => value + 1)

  if (data === null) {
    return (
      <section className="flex flex-col gap-2" aria-labelledby="global-agents-heading">
        <h2 id="global-agents-heading" className="font-medium">Global agents</h2>
        <p className={error === null ? 'flex items-center gap-2 text-muted-foreground' : 'text-destructive'}>
          {error === null ? <><Spinner /> Loading global profiles…</> : error}
        </p>
      </section>
    )
  }

  const profiles: readonly (ChatAgent | ChatSubagent)[] = kind === 'agent' ? data.agents : data.subagents
  const archived: readonly (ChatAgent | ChatSubagent)[] = kind === 'agent' ? data.archivedAgents : data.archivedSubagents
  const current = profiles.find((profile) => profile.id === editing)
  const noun = kind === 'agent' ? 'agent' : 'sub agent'

  const saveProfile = async (draft: ProfileEditorDraft): Promise<string> => {
    const base: Omit<AgentDraft, 'approvalPolicy'> = {
      name: draft.name,
      description: draft.description,
      allowAll: draft.allowAll,
      systemPromptAppend: draft.systemPromptAppend,
      instructions: draft.instructions,
      credentialId: draft.credentialId,
      modelId: draft.modelId,
      thinkingLevel: draft.thinkingLevel,
    }

    if (kind === 'agent') {
      const agent: AgentDraft = { ...base, approvalPolicy: draft.approvalPolicy }
      const saved = current === undefined
        ? await createGlobalAgent(agent)
        : await updateGlobalAgent(current.id, agent)
      return saved.id
    }

    if (draft.modelId === null) throw new Error('choose a default model')
    const subagent: SubagentDraft = {
      ...base,
      modelId: draft.modelId,
      allowedModels: [...new Set([draft.modelId, ...draft.allowedModels])],
      callableByAll: draft.callableByAll,
      callableBy: draft.callableBy,
    }
    const saved = current === undefined
      ? await createGlobalSubagent(subagent)
      : await updateGlobalSubagent(current.id, subagent)
    return saved.id
  }

  const archivedGroup = archived.length === 0 ? null : (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer text-muted-foreground">
        Archived global {kind === 'agent' ? 'agents' : 'sub agents'} ({archived.length})
      </summary>
      <ul className="mt-2 flex flex-col gap-2">
        {archived.map((profile) => (
          <li key={profile.id} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{profile.name}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void (kind === 'agent'
                  ? setGlobalAgentArchived(profile.id, false)
                  : setGlobalSubagentArchived(profile.id, false)
                ).then(reload, (failure: unknown) =>
                  setError(messageOf(failure, `the ${noun} could not be restored`)),
                )
              }
            >
              Restore
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              onClick={() => {
                if (!window.confirm(`Delete ${profile.name} for good?`)) return
                void (kind === 'agent' ? deleteGlobalAgent(profile.id) : deleteGlobalSubagent(profile.id))
                  .then(reload, (failure: unknown) => setError(messageOf(failure, `the ${noun} could not be deleted`)))
              }}
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </details>
  )

  return (
    <section className="flex flex-col gap-3" aria-labelledby="global-agents-heading">
      <div className="flex flex-col gap-1">
        <h2 id="global-agents-heading" className="font-medium">Global agents</h2>
        <p className="text-sm text-muted-foreground">
          One copy for the whole install: every workspace sees these profiles, and their tools resolve against whatever
          that workspace links when a conversation runs. Workspaces show them read-only.
        </p>
      </div>
      {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex gap-2" role="tablist" aria-label="Global profile kind">
        {(['agent', 'subagent'] as const).map((candidate) => (
          <Button
            key={candidate}
            type="button"
            size="sm"
            variant={candidate === kind ? 'secondary' : 'ghost'}
            role="tab"
            aria-selected={candidate === kind}
            onClick={() => {
              setKind(candidate)
              setEditing(null)
            }}
          >
            {candidate === 'agent' ? 'Global agents' : 'Global sub agents'}
          </Button>
        ))}
      </div>
      <MasterDetail
        listLabel={kind === 'agent' ? 'Global agents' : 'Global sub agents'}
        newLabel={kind === 'agent' ? 'New global agent' : 'New global sub agent'}
        items={profiles.map((profile) => ({
          id: profile.id,
          name: profile.name,
          detail: profile.description,
          badge: 'isDefault' in profile && profile.isDefault
            ? <Badge variant="secondary" className="text-[10px]">Default</Badge>
            : undefined,
        }))}
        selection={editing}
        onSelect={setEditing}
        emptyText={kind === 'agent' ? 'No global agents yet.' : 'No global sub agents yet.'}
        archived={archivedGroup}
        renderDetail={() => (
          <ProfileEditor
            key={`${kind}-${editing}-${loaded}`}
            kind={kind}
            profile={current}
            workspace={null}
            choices={data.choices}
            callableAgents={data.agents}
            delegatesTo={current === undefined ? [] : data.subagents
              .filter((subagent) => subagent.callableByAll || subagent.callableBy.includes(current.id))
              .map((subagent) => subagent.name)}
            onOpenProviders={onOpenProviders}
            onDone={(savedId) => {
              setEditing(savedId ?? null)
              reload()
            }}
            onSave={saveProfile}
            onArchive={async () => {
              if (current === undefined) return
              if (kind === 'agent') await setGlobalAgentArchived(current.id, true)
              else await setGlobalSubagentArchived(current.id, true)
            }}
          />
        )}
      />
    </section>
  )
}
