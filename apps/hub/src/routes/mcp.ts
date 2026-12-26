import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listRemoteMcpTools } from '../mcp/remote-client.js';
import { decryptSecret, encryptSecret } from '../security/crypto.js';
import { signCakeJwt } from '../security/sso-jwt.js';
import { requireAuth, type HubServices } from './context.js';

const HttpUrlSchema = z
  .string()
  .trim()
  .url('Invalid MCP server URL')
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'MCP server URL must use http:// or https://' },
  );

const CreateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: HttpUrlSchema,
  authToken: z.string().trim().min(1).max(4096).optional(),
  enabled: z.boolean().optional(),
});

const UpdateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  url: HttpUrlSchema.optional(),
  authToken: z.string().max(4096).nullable().optional(),
  enabled: z.boolean().optional(),
});

const ConnectDashMcpSchema = z
  .object({
    url: HttpUrlSchema.optional(),
    name: z.string().trim().min(1).max(120).optional(),
  })
  .optional();

const DASH_MCP_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

function maskLast4(secret: string): string {
  if (secret.length <= 4) {
    return secret;
  }
  return secret.slice(-4);
}

export function registerMcpRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/mcp/servers', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const servers = await services.store.listRemoteMcpServers(auth.user.id);
    return { servers };
  });

  app.post('/api/mcp/servers', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = CreateMcpServerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid MCP server payload' });
    }

    const rawToken = parsed.data.authToken;
    const encryptedAuthToken = rawToken
      ? encryptSecret(services.config.masterKey, auth.user.id, rawToken)
      : undefined;
    const last4 = rawToken ? maskLast4(rawToken) : undefined;

    const server = await services.store.createRemoteMcpServer(auth.user.id, {
      name: parsed.data.name,
      url: parsed.data.url,
      enabled: parsed.data.enabled ?? true,
      ...(encryptedAuthToken !== undefined ? { encryptedAuthToken } : {}),
      ...(last4 !== undefined ? { last4 } : {}),
    });
    return reply.status(201).send({ server });
  });

  app.patch('/api/mcp/servers/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = UpdateMcpServerSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid MCP server patch' });
    }

    let encryptedAuthToken: string | null | undefined;
    let last4: string | null | undefined;
    if (parsed.data.authToken !== undefined) {
      const trimmed = parsed.data.authToken === null ? '' : parsed.data.authToken.trim();
      if (trimmed === '') {
        encryptedAuthToken = null;
        last4 = null;
      } else {
        encryptedAuthToken = encryptSecret(services.config.masterKey, auth.user.id, trimmed);
        last4 = maskLast4(trimmed);
      }
    }

    const updated = await services.store.updateRemoteMcpServer(auth.user.id, id, {
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.url !== undefined ? { url: parsed.data.url } : {}),
      ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
      ...(encryptedAuthToken !== undefined ? { encryptedAuthToken } : {}),
      ...(last4 !== undefined ? { last4 } : {}),
    });
    if (!updated) {
      return reply.status(404).send({ error: 'Remote MCP server not found.' });
    }
    return { server: updated };
  });

  app.delete('/api/mcp/servers/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const deleted = await services.store.deleteRemoteMcpServer(auth.user.id, id);
    if (!deleted) {
      return reply.status(404).send({ error: 'Remote MCP server not found.' });
    }
    return { ok: true };
  });

  app.post('/api/mcp/servers/:id/test', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const found = await services.store.getRemoteMcpServerWithToken(auth.user.id, id);
    if (!found) {
      return reply.status(404).send({ error: 'Remote MCP server not found.' });
    }

    const authToken = found.encryptedAuthToken
      ? decryptSecret(services.config.masterKey, auth.user.id, found.encryptedAuthToken)
      : undefined;

    try {
      const tools = await listRemoteMcpTools({
        url: found.server.url,
        authToken,
        fetchFn: services.mcpFetchFn,
      });
      const updated = await services.store.updateRemoteMcpServer(auth.user.id, id, {
        lastStatus: 'online',
        lastError: null,
        toolCount: tools.length,
      });
      return { server: updated ?? found.server, tools };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const updated = await services.store.updateRemoteMcpServer(auth.user.id, id, {
        lastStatus: 'error',
        lastError: errorMessage.slice(0, 500),
        toolCount: 0,
      });
      return { server: updated ?? found.server, tools: [] };
    }
  });

  app.post('/api/mcp/remote/connect-dash', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = ConnectDashMcpSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid Dash MCP connect payload' });
    }

    const rawUrl = parsed.data?.url ?? services.config.defaultDashMcpUrl;
    if (!rawUrl) {
      return reply.status(400).send({ error: 'Dash MCP URL is not configured on this Hub.' });
    }
    const urlCheck = HttpUrlSchema.safeParse(rawUrl);
    if (!urlCheck.success) {
      return reply
        .status(400)
        .send({ error: urlCheck.error.issues[0]?.message ?? 'Invalid Dash MCP URL' });
    }
    const url = urlCheck.data;
    const name = parsed.data?.name ?? services.config.defaultDashMcpName ?? 'Dash';

    const token = signCakeJwt(
      services.config.masterKey,
      {
        sub: auth.user.id,
        username: auth.user.username,
        isAdmin: auth.user.isAdmin,
        aud: 'cake-dash-mcp',
        scope: 'mcp',
      },
      DASH_MCP_TOKEN_TTL_SECONDS,
    );
    const encryptedAuthToken = encryptSecret(services.config.masterKey, auth.user.id, token);
    const last4 = maskLast4(token);

    const existingServers = await services.store.listRemoteMcpServers(auth.user.id);
    const existing = existingServers.find((item) => item.url === url || item.name === name);
    const updated = existing
      ? await services.store.updateRemoteMcpServer(auth.user.id, existing.id, {
          name,
          url,
          enabled: true,
          encryptedAuthToken,
          last4,
        })
      : undefined;
    const server =
      updated ??
      (await services.store.createRemoteMcpServer(auth.user.id, {
        name,
        url,
        enabled: true,
        encryptedAuthToken,
        last4,
      }));

    return reply.status(201).send({ server });
  });
}
