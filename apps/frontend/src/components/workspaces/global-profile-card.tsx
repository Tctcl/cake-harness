import { useEffect, useState } from 'react'

import { getAgentGrants, getWorkspaceGrants, skillApi } from '../../lib/capability-api.ts'
import type { ChatAgent, WorkspaceSummary } from '../../lib/chat-api.ts'
import type { ChatSubagent } from '../../lib/subagent-api.ts'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'

const messageOf = (failure: unknown): string => (failure instanceof Error ? failure.message : 'the grants failed to load')

/**
 * A global profile as one workspace sees it: read-only, because editing it there would change it everywhere. What it may
 * actually use is a per-run intersection, so a grant this workspace does not link is named here rather than hidden.
 */
export function GlobalProfileCard({
  kind,
  profile,
  workspace,
  onOpenSettings,
}: {
  readonly kind: 'agent' | 'subagent'
  readonly profile: ChatAgent | ChatSubagent
  readonly workspace: WorkspaceSummary
  readonly onOpenSettings: () => void
}) {
  const [unavailable, setUnavailable] = useState<readonly string[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([getAgentGrants(profile.id), getWorkspaceGrants(workspace.id), skillApi.list(false)]).then(
      ([grants, ceiling, skills]) => {
        if (cancelled) return
        const linked = new Set(ceiling.grants.skills)
        setUnavailable(
          grants.skills
            .filter((id) => !linked.has(id))
            .map((id) => skills.find((skill) => skill.id === id)?.name ?? id),
        )
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure))
      },
    )

    return () => {
      cancelled = true
    }
  }, [profile.id, workspace.id])

  return (
    <div className="flex max-w-3xl flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">{profile.name}</h2>
        <Badge variant="secondary" className="text-[10px]">Global</Badge>
        {'isDefault' in profile && profile.isDefault
          ? <Badge variant="secondary" className="text-[10px]">Default</Badge>
          : null}
      </div>
      <p className="text-muted-foreground">{profile.description === '' ? 'No description.' : profile.description}</p>
      <p className="rounded-md border border-dashed p-3 text-muted-foreground">
        This {kind === 'agent' ? 'agent' : 'sub agent'} belongs to the whole install, not this workspace. Its tools are
        resolved here at run time: whatever this workspace does not link is simply not offered to a turn.
      </p>
      {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}
      {unavailable === null || unavailable.length === 0 ? null : (
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <Badge variant="outline">Unavailable in this workspace</Badge>
          <span>{unavailable.join(', ')}</span>
        </p>
      )}
      <Button type="button" size="sm" className="self-start" onClick={onOpenSettings}>
        Edit in Settings
      </Button>
    </div>
  )
}
