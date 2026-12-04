import { request } from './http.ts'

/** What a card can draw better than a filename: a picture, a page, prose, or only a download. */
export type ArtifactKind = 'image' | 'pdf' | 'markdown' | 'text' | 'other'

/** One file a conversation collected, as the backend records it. It carries no bytes: the card downloads those. */
export interface Artifact {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly kind: ArtifactKind
  readonly size: number
  /** The `artifact_send` call that produced it, so the transcript can show the card in the tool row's place. */
  readonly callId: string | null
  readonly createdBy: 'agent' | 'user'
  readonly createdAt: string
}

/** A body without the key is an empty collection, which is what a stub in another suite may answer. */
export const listThreadArtifacts = async (threadId: string): Promise<Artifact[]> =>
  (await request<{ artifacts?: Artifact[] }>(`/threads/${encodeURIComponent(threadId)}/artifacts`)).artifacts ?? []

/** The bytes of one artifact, inline: the same URL is the preview and the download. */
export const artifactPath = (id: string): string => `/artifacts/${encodeURIComponent(id)}/content`

/** A size a person can read at a glance: `842 B`, `12.4 KiB`, `3.1 MiB`. */
export const formatArtifactSize = (size: number): string => {
  if (size < 1024) return `${String(size)} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`

  return `${(size / (1024 * 1024)).toFixed(1)} MiB`
}
