import { DownloadIcon, FileIcon, ImageIcon, Share2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { Artifact } from '../../lib/artifact-api.ts'
import { artifactPath, formatArtifactSize, listThreadArtifacts } from '../../lib/artifact-api.ts'
import { Button } from '../ui/button.tsx'
import { ShareLinkDialog } from '../chat/share-link-dialog.tsx'

/**
 * What the conversation collected, newest last, in its Info tab. A file the agent sent is part of what the conversation
 * is, so it belongs here rather than only in the transcript that scrolled away.
 */
export function ArtifactList({ threadId }: { threadId: string }) {
  const [artifacts, setArtifacts] = useState<readonly Artifact[]>([])
  const [error, setError] = useState<string | null>(null)
  const [sharing, setSharing] = useState<Artifact | null>(null)

  useEffect(() => {
    let cancelled = false
    void listThreadArtifacts(threadId).then(
      (loaded) => {
        if (!cancelled) setArtifacts(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'the artifacts failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [threadId])

  if (error !== null) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {error}
      </p>
    )
  }

  if (artifacts.length === 0) {
    return <p className="text-xs text-muted-foreground">Nothing sent yet. Ask the agent for a file, chart or report.</p>
  }

  return (
    <>
      <ul className="flex flex-col gap-2">
        {artifacts.map((artifact) => {
          const Icon = artifact.kind === 'image' ? ImageIcon : FileIcon

          return (
            <li key={artifact.id} className="flex items-center gap-2 text-sm">
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{artifact.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatArtifactSize(artifact.size)}</span>
              <Button variant="ghost" size="icon-xs" asChild>
                <a href={artifactPath(artifact.id)} download={artifact.name} aria-label={`Download ${artifact.name}`}>
                  <DownloadIcon aria-hidden />
                </a>
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Share ${artifact.name}`}
                onClick={() => setSharing(artifact)}
              >
                <Share2Icon aria-hidden />
              </Button>
            </li>
          )
        })}
      </ul>
      {sharing === null ? null : (
        <ShareLinkDialog
          title={`Share ${sharing.name}`}
          input={{ kind: 'artifact', targetId: sharing.id }}
          onClose={() => setSharing(null)}
        />
      )}
    </>
  )
}
