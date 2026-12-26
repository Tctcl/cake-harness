import type { ArtifactKind } from '@cake/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { StoreNotFoundError } from '../db/store.js';
import { requireAuth, type HubServices } from './context.js';

const UpsertArtifactSchema = z.object({
  artifactId: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(200),
  kind: z.enum(['html', 'svg', 'markdown', 'mermaid', 'mcp-app']),
  content: z.string().max(1_000_000),
  mimeType: z.string().trim().min(1).max(128).optional(),
  sourceLabel: z.string().trim().min(1).max(120).optional(),
  mcpAppUri: z.string().trim().min(1).max(500).optional(),
});

function defaultMimeType(kind: ArtifactKind): string {
  switch (kind) {
    case 'html':
    case 'mcp-app':
      return 'text/html';
    case 'svg':
      return 'image/svg+xml';
    case 'markdown':
    case 'mermaid':
      return 'text/markdown';
  }
}

export function registerArtifactsRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/threads/:id/artifacts', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }
    const artifacts = await services.store.listThreadArtifacts(auth.user.id, id);
    return { artifacts };
  });

  app.post('/api/threads/:id/artifacts', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = UpsertArtifactSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid artifact payload' });
    }

    try {
      const artifact = await services.store.upsertArtifact(auth.user.id, id, {
        artifactId: parsed.data.artifactId,
        title: parsed.data.title,
        kind: parsed.data.kind,
        content: parsed.data.content,
        mimeType: parsed.data.mimeType ?? defaultMimeType(parsed.data.kind),
        sourceLabel: parsed.data.sourceLabel ?? auth.user.username,
        mcpAppUri: parsed.data.mcpAppUri,
      });

      const latest = artifact.versions[artifact.versions.length - 1];
      await services.eventHub.emitThreadEvent(auth.user.id, id, 'artifact_emitted', {
        artifactId: artifact.id,
        title: artifact.title,
        kind: artifact.kind,
        sourceLabel: artifact.sourceLabel,
        version: artifact.latestVersion,
        mimeType: latest?.mimeType ?? defaultMimeType(artifact.kind),
        content: latest?.content ?? parsed.data.content,
        ...(artifact.mcpAppUri !== null ? { mcpAppUri: artifact.mcpAppUri } : {}),
      });

      return reply.status(201).send({ artifact });
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      throw err;
    }
  });
}
