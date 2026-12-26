import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  PublicShareView,
  ShareLinkRecord,
  ShareScope,
  ThreadRecord,
  UserPublic,
} from '@cake/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';
import { generateToken } from '../security/crypto.js';
import { injectOpenGraphMeta, redactEventsForShare } from '../sharing/redactor.js';
import { requireAuth, type HubServices } from './context.js';

const ShareScopePatchSchema = z.object({
  artifacts: z.boolean().optional(),
  toolCalls: z.boolean().optional(),
  subagents: z.boolean().optional(),
});

const CreateShareSchema = z.object({
  targetType: z.enum(['thread', 'artifact']).optional(),
  artifactId: z.string().trim().min(1).max(128).nullable().optional(),
  mode: z.enum(['view', 'collaborate']).optional(),
  scope: ShareScopePatchSchema.optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const UpdateShareSchema = z.object({
  mode: z.enum(['view', 'collaborate']).optional(),
  scope: ShareScopePatchSchema.optional(),
});

const GuestMessageSchema = z.object({
  displayName: z.string().trim().min(1).max(64),
  text: z.string().trim().min(1).max(20_000),
});

const PUBLIC_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

const MINIMAL_SHARE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Cake Share</title>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

function applyPublicSecurityHeaders(reply: FastifyReply): void {
  for (const [key, value] of Object.entries(PUBLIC_SECURITY_HEADERS)) {
    reply.header(key, value);
  }
}

function checkPublicRateLimit(
  request: FastifyRequest,
  reply: FastifyReply,
  services: HubServices,
): boolean {
  const rate = services.publicShareRateLimiter.check(request.ip);
  if (!rate.allowed) {
    reply.header('Retry-After', String(rate.retryAfterSeconds));
    void reply
      .status(429)
      .send({ error: 'Too many requests. Please try again shortly.' });
    return false;
  }
  return true;
}

async function resolveActivePublicShare(
  token: string,
  services: HubServices,
): Promise<
  | {
      readonly share: ShareLinkRecord;
      readonly thread: ThreadRecord;
      readonly owner: UserPublic;
    }
  | undefined
> {
  const share = await services.store.getShareLinkByTokenInternal(token);
  if (!share) {
    return undefined;
  }
  if (share.revokedAt !== null) {
    return undefined;
  }
  if (share.expiresAt !== null && share.expiresAt <= new Date().toISOString()) {
    return undefined;
  }

  const [thread, owner] = await Promise.all([
    services.store.getThread(share.ownerUserId, share.threadId),
    services.store.getUserById(share.ownerUserId),
  ]);
  if (!thread || !owner) {
    return undefined;
  }

  return { share, thread, owner };
}

async function buildPublicShareView(
  share: ShareLinkRecord,
  thread: ThreadRecord,
  owner: UserPublic,
  services: HubServices,
): Promise<PublicShareView> {
  const allEvents = await services.store.listThreadEvents(
    share.ownerUserId,
    share.threadId,
  );
  const redactedEvents = redactEventsForShare(allEvents, share.scope);

  const artifacts = share.scope.artifacts
    ? await services.store.listThreadArtifacts(share.ownerUserId, share.threadId)
    : [];
  const activeArtifact =
    share.targetType === 'artifact' && share.artifactId !== null
      ? (artifacts.find((a) => a.id === share.artifactId) ?? null)
      : null;

  const title =
    share.targetType === 'artifact' && activeArtifact
      ? activeArtifact.title
      : thread.title;

  return {
    token: share.token,
    targetType: share.targetType,
    mode: share.mode,
    title,
    ownerName: owner.username,
    scope: share.scope,
    events: redactedEvents,
    artifacts,
    activeArtifact,
    participants: services.eventHub.listShareParticipants(share.token),
  };
}

export function registerSharingRoutes(app: FastifyInstance, services: HubServices): void {
  // ---------------------------------------------------------------------------
  // Owner Share Management Routes (requireAuth)
  // ---------------------------------------------------------------------------

  app.get('/api/shares', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const links = await services.store.listOwnerShareLinks(auth.user.id);
    const shares = links.map((link) => ({
      ...link,
      participants: services.eventHub.listShareParticipants(link.token),
    }));
    return { shares };
  });

  app.get('/api/threads/:id/share', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }
    const share = await services.store.getThreadShareLink(auth.user.id, id);
    return {
      share: share
        ? {
            ...share,
            participants: services.eventHub.listShareParticipants(share.token),
          }
        : null,
    };
  });

  app.post('/api/threads/:id/share', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = CreateShareSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid share payload' });
    }

    const scope: ShareScope = {
      artifacts: parsed.data.scope?.artifacts === true,
      toolCalls: parsed.data.scope?.toolCalls === true,
      subagents: parsed.data.scope?.subagents === true,
    };

    try {
      const share = await services.store.createShareLink(auth.user.id, {
        token: generateToken(32),
        targetType: parsed.data.targetType ?? 'thread',
        threadId: id,
        artifactId: parsed.data.artifactId ?? null,
        mode: parsed.data.mode ?? 'view',
        scope,
        expiresAt: parsed.data.expiresAt ?? null,
      });
      return reply.status(201).send({ share });
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.patch('/api/shares/:token', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { token } = request.params as { token: string };
    const parsed = UpdateShareSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid share update payload' });
    }

    const updated = await services.store.updateShareLink(auth.user.id, token, {
      mode: parsed.data.mode,
      scope: parsed.data.scope,
    });
    if (!updated) {
      return reply.status(404).send({ error: 'Share link not found.' });
    }

    services.eventHub.updateShareGuestContext(token, {
      scope: updated.scope,
      mode: updated.mode,
    });

    return {
      share: {
        ...updated,
        participants: services.eventHub.listShareParticipants(token),
      },
    };
  });

  app.delete('/api/shares/:token', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { token } = request.params as { token: string };
    const revoked = await services.store.revokeShareLink(auth.user.id, token);
    if (!revoked) {
      return reply.status(404).send({ error: 'Share link not found.' });
    }
    services.eventHub.disconnectShareGuests(token);
    return { ok: true };
  });

  // ---------------------------------------------------------------------------
  // Public Share Routes (No owner session; rate-limited BEFORE token lookup)
  // ---------------------------------------------------------------------------

  app.get('/s/:token', async (request, reply) => {
    applyPublicSecurityHeaders(reply);
    if (!checkPublicRateLimit(request, reply, services)) {
      return;
    }
    const { token } = request.params as { token: string };
    const resolved = await resolveActivePublicShare(token, services);
    if (!resolved) {
      return reply.status(404).send({ error: 'Not found.' });
    }

    const view = await buildPublicShareView(
      resolved.share,
      resolved.thread,
      resolved.owner,
      services,
    );

    const indexPath = path.join(services.config.webDistDir, 'index.html');
    let baseHtml = MINIMAL_SHARE_HTML;
    try {
      baseHtml = await fs.readFile(indexPath, 'utf8');
    } catch {
      // Fall back to minimal HTML shell when web dist is not built.
    }

    const html = injectOpenGraphMeta(baseHtml, view);
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/api/public/s/:token', async (request, reply) => {
    applyPublicSecurityHeaders(reply);
    if (!checkPublicRateLimit(request, reply, services)) {
      return;
    }
    const { token } = request.params as { token: string };
    const resolved = await resolveActivePublicShare(token, services);
    if (!resolved) {
      return reply.status(404).send({ error: 'Not found.' });
    }

    return buildPublicShareView(
      resolved.share,
      resolved.thread,
      resolved.owner,
      services,
    );
  });

  app.get('/api/public/s/:token/stream', async (request, reply) => {
    applyPublicSecurityHeaders(reply);
    if (!checkPublicRateLimit(request, reply, services)) {
      return;
    }
    const { token } = request.params as { token: string };
    const resolved = await resolveActivePublicShare(token, services);
    if (!resolved) {
      return reply.status(404).send({ error: 'Not found.' });
    }

    const q = request.query as { afterSeq?: string; guestName?: string };
    const parsedSeq = q.afterSeq ? Number.parseInt(q.afterSeq, 10) : 0;
    const afterSeq = Number.isFinite(parsedSeq) && parsedSeq > 0 ? parsedSeq : 0;
    const guestName =
      q.guestName && q.guestName.trim() !== '' ? q.guestName.trim().slice(0, 64) : 'Guest';

    reply.hijack();
    await services.eventHub.subscribeGuestShare(
      resolved.share.token,
      guestName,
      afterSeq,
      reply.raw,
      PUBLIC_SECURITY_HEADERS,
    );
  });

  app.post('/api/public/s/:token/messages', async (request, reply) => {
    applyPublicSecurityHeaders(reply);
    if (!checkPublicRateLimit(request, reply, services)) {
      return;
    }
    const { token } = request.params as { token: string };
    const resolved = await resolveActivePublicShare(token, services);
    if (!resolved) {
      return reply.status(404).send({ error: 'Not found.' });
    }

    if (resolved.share.mode !== 'collaborate') {
      return reply.status(403).send({ error: 'This share link is view-only.' });
    }

    const parsed = GuestMessageSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid guest message payload' });
    }

    const guestUnavailableMessage =
      'This shared chat cannot reply right now (no Hub AI provider configured by the owner).';

    try {
      // Owner-Sovereign Untrusted Guest Rule: always execute on Hub PiEngine in read-only 'ask'
      // posture without touching workers, approvals, or owner thread mode/YOLO settings.
      const result = await services.piEngine.startTurn({
        userId: resolved.share.ownerUserId,
        threadId: resolved.share.threadId,
        text: parsed.data.text,
        authorName: `guest:${parsed.data.displayName}`,
        isGuest: true,
      });
      if (result.failedImmediately) {
        await services.eventHub.emitThreadEvent(
          resolved.share.ownerUserId,
          resolved.share.threadId,
          'guest_notice',
          {
            message: guestUnavailableMessage,
            level: 'error',
          },
        );
      }
      return reply.status(201).send({
        ok: true,
        runId: result.runId,
        event: result.userEvent,
        ...(result.failedImmediately
          ? { failedImmediately: true, notice: guestUnavailableMessage }
          : {}),
      });
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: 'Not found.' });
      }
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      await services.eventHub
        .emitThreadEvent(
          resolved.share.ownerUserId,
          resolved.share.threadId,
          'guest_notice',
          {
            message: guestUnavailableMessage,
            level: 'error',
          },
        )
        .catch(() => undefined);
      return reply.status(503).send({ error: guestUnavailableMessage });
    }
  });
}
