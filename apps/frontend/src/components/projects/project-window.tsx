import { useEffect, useState } from 'react'

import type { EnvironmentListing } from '../../lib/environment-api.ts'
import { listEnvironments } from '../../lib/environment-api.ts'
import type { Project, ProjectOverview } from '../../lib/project-api.ts'
import { readProjectOverview } from '../../lib/project-api.ts'
import { Spinner } from '../ui/spinner.tsx'
import { ProjectDetail } from './project-detail.tsx'

/**
 * One project's page, loaded from its id: the overview read and the environments it may be pointed at arrive together,
 * so the page never draws a form whose options are still on their way. The shell decides where the page is shown; this
 * is only its loader.
 */
export function ProjectWindow({
  project,
  initialTab,
  onChanged,
  onOpenThread,
  onOpenProviders,
}: {
  /** The project's row from the sidebar's list: the page needs its environment, which the overview does not carry. */
  readonly project: Project
  readonly initialTab?: 'overview' | 'agents' | 'skills' | 'mcp' | 'settings'
  readonly onChanged: () => void
  readonly onOpenThread: (threadId: string) => void
  readonly onOpenProviders: () => void
}) {
  const [overview, setOverview] = useState<ProjectOverview | null>(null)
  const [environments, setEnvironments] = useState<readonly EnvironmentListing[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    void Promise.all([readProjectOverview(project.id), listEnvironments()]).then(
      ([loadedOverview, loadedEnvironments]) => {
        if (cancelled) return
        setOverview(loadedOverview)
        setEnvironments(loadedEnvironments)
      },
      (failure: unknown) => {
        if (cancelled) return
        setError(failure instanceof Error ? failure.message : 'the project failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [project.id, nonce])

  if (error !== null) {
    return (
      <p role="alert" className="p-3 text-sm text-destructive">
        {error}
      </p>
    )
  }

  if (overview === null || environments === null) {
    return (
      <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
        <Spinner /> Loading project…
      </p>
    )
  }

  return (
    <div className="p-3">
      <ProjectDetail
        project={{ ...overview.project, environmentId: project.environmentId }}
        overview={overview}
        environments={environments}
        initialTab={initialTab}
        onChanged={() => {
          // The shell re-reads its own lists (a rename reaches the sidebar), and this page re-reads the overview.
          onChanged()
          setNonce((current) => current + 1)
        }}
        onOpenThread={onOpenThread}
        onOpenProviders={onOpenProviders}
      />
    </div>
  )
}
