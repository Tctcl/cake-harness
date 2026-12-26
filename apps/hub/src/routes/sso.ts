import crypto from 'node:crypto';
import type { InstanceInfo } from '@cake/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { generateToken } from '../security/crypto.js';
import { signCakeJwt, verifyCakeJwt } from '../security/sso-jwt.js';
import { getOptionalAuth, requireAuth, type HubServices } from './context.js';

const SSO_CODE_TTL_MS = 60_000;
const SSO_CODE_MAX_ENTRIES = 500;
const SSO_ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour
const DASH_MCP_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

interface PendingSsoCode {
  readonly userId: string;
  readonly username: string;
  readonly isAdmin: boolean;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly clientId: string;
  readonly expiresAt: number;
}

const AuthorizeQuerySchema = z.object({
  client_id: z.string().trim().min(1, 'client_id is required').max(128),
  redirect_uri: z.string().trim().min(1, 'redirect_uri is required').max(2048),
  state: z.string().max(512).optional(),
  code_challenge: z.string().trim().min(1, 'code_challenge is required').max(256),
  code_challenge_method: z.literal('S256', {
    errorMap: () => ({ message: 'code_challenge_method must be S256' }),
  }),
  response_type: z.literal('code', {
    errorMap: () => ({ message: 'response_type must be code' }),
  }),
});

const TokenBodySchema = z.object({
  grant_type: z.literal('authorization_code', {
    errorMap: () => ({ message: 'grant_type must be authorization_code' }),
  }),
  code: z.string().trim().min(1, 'code is required').max(256),
  redirect_uri: z.string().trim().min(1, 'redirect_uri is required').max(2048),
  code_verifier: z.string().min(1, 'code_verifier is required').max(256),
  client_id: z.string().trim().min(1).max(128).optional(),
});

function extractOrigin(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function getTrustedOrigins(services: HubServices): Set<string> {
  const origins = new Set<string>();
  const rawList = process.env.CAKE_SSO_ALLOWED_ORIGINS;
  if (rawList) {
    for (const part of rawList.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) {
        continue;
      }
      const origin = extractOrigin(trimmed);
      if (origin) {
        origins.add(origin);
      }
    }
  }
  if (services.config.defaultDashMcpUrl) {
    const dashOrigin = extractOrigin(services.config.defaultDashMcpUrl);
    if (dashOrigin) {
      origins.add(dashOrigin);
    }
  }
  return origins;
}

function isTrustedRedirectUri(rawRedirectUri: string, services: HubServices): URL | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawRedirectUri);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return undefined;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return undefined;
  }

  const trustedOrigins = getTrustedOrigins(services);
  if (trustedOrigins.has(parsed.origin)) {
    return parsed;
  }

  if (
    services.config.nodeEnv !== 'production' &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  ) {
    return parsed;
  }

  return undefined;
}

function storePendingCode(
  pendingCodes: Map<string, PendingSsoCode>,
  code: string,
  entry: PendingSsoCode,
  nowMs: number,
): void {
  for (const [key, value] of pendingCodes) {
    if (value.expiresAt <= nowMs) {
      pendingCodes.delete(key);
    }
  }
  while (pendingCodes.size >= SSO_CODE_MAX_ENTRIES) {
    const oldestKey = pendingCodes.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    pendingCodes.delete(oldestKey);
  }
  pendingCodes.set(code, entry);
}

function verifyPkceChallenge(codeVerifier: string, expectedChallenge: string): boolean {
  const actualChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier, 'utf8')
    .digest('base64url');
  const actualBuf = Buffer.from(actualChallenge, 'utf8');
  const expectedBuf = Buffer.from(expectedChallenge, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function buildInstanceInfo(services: HubServices): InstanceInfo {
  return {
    name: services.config.instanceName,
    profile: services.config.instanceProfile,
    requireZdrAdvisory: services.config.instanceProfile === 'business',
    defaultDashMcpName: services.config.defaultDashMcpName,
    defaultDashMcpUrl: services.config.defaultDashMcpUrl,
  };
}

/**
 * Registers Cake Hub OAuth 2.0 Authorization Code + PKCE SSO routes.
 */
export function registerSsoRoutes(app: FastifyInstance, services: HubServices): void {
  const pendingCodes = new Map<string, PendingSsoCode>();

  app.get('/api/sso/authorize', async (request, reply) => {
    const parsed = AuthorizeQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid SSO authorize parameters' });
    }

    const trustedRedirect = isTrustedRedirectUri(parsed.data.redirect_uri, services);
    if (!trustedRedirect) {
      return reply.status(400).send({ error: 'Untrusted or invalid redirect_uri.' });
    }

    const auth = await getOptionalAuth(request, services);
    if (!auth) {
      return reply.redirect(`/?next=${encodeURIComponent(request.url)}`, 302);
    }

    const nowMs = Date.now();
    const code = generateToken(32);
    storePendingCode(
      pendingCodes,
      code,
      {
        userId: auth.user.id,
        username: auth.user.username,
        isAdmin: auth.user.isAdmin,
        redirectUri: parsed.data.redirect_uri,
        codeChallenge: parsed.data.code_challenge,
        clientId: parsed.data.client_id,
        expiresAt: nowMs + SSO_CODE_TTL_MS,
      },
      nowMs,
    );

    const target = new URL(trustedRedirect.toString());
    target.searchParams.set('code', code);
    if (parsed.data.state !== undefined) {
      target.searchParams.set('state', parsed.data.state);
    }
    return reply.redirect(target.toString(), 302);
  });

  app.post('/api/sso/token', async (request, reply) => {
    const parsed = TokenBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid SSO token request' });
    }

    const { code, redirect_uri, code_verifier, client_id } = parsed.data;
    const pending = pendingCodes.get(code);
    if (!pending) {
      return reply.status(400).send({ error: 'Invalid or already used authorization code.' });
    }
    if (pending.expiresAt <= Date.now()) {
      pendingCodes.delete(code);
      return reply.status(400).send({ error: 'Authorization code has expired.' });
    }
    if (pending.redirectUri !== redirect_uri) {
      return reply.status(400).send({ error: 'redirect_uri mismatch.' });
    }
    if (client_id !== undefined && client_id !== pending.clientId) {
      return reply.status(400).send({ error: 'client_id mismatch.' });
    }
    if (!verifyPkceChallenge(code_verifier, pending.codeChallenge)) {
      return reply.status(400).send({ error: 'Invalid PKCE code_verifier.' });
    }

    // Enforce single-use authorization code.
    pendingCodes.delete(code);

    const audience = client_id || pending.clientId || 'cake-dash';
    const accessToken = signCakeJwt(
      services.config.masterKey,
      {
        sub: pending.userId,
        username: pending.username,
        isAdmin: pending.isAdmin,
        aud: audience,
        scope: 'openid profile',
      },
      SSO_ACCESS_TOKEN_TTL_SECONDS,
    );

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: SSO_ACCESS_TOKEN_TTL_SECONDS,
      user: {
        id: pending.userId,
        username: pending.username,
        isAdmin: pending.isAdmin,
      },
    };
  });

  app.get('/api/sso/userinfo', async (request, reply) => {
    const authHeader = request.headers.authorization;
    if (typeof authHeader !== 'string') {
      return reply.status(401).send({ error: 'Missing Authorization bearer token.' });
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const token = match?.[1]?.trim();
    if (!token) {
      return reply.status(401).send({ error: 'Invalid Authorization header.' });
    }

    try {
      const claims = verifyCakeJwt(services.config.masterKey, token);
      return {
        sub: claims.sub,
        userId: claims.sub,
        username: claims.username,
        isAdmin: claims.isAdmin,
        instance: buildInstanceInfo(services),
      };
    } catch {
      return reply.status(401).send({ error: 'Invalid or expired bearer token.' });
    }
  });

  app.post('/api/sso/dash-mcp-token', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }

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

    return {
      token,
      token_type: 'Bearer',
      expires_in: DASH_MCP_TOKEN_TTL_SECONDS,
      aud: 'cake-dash-mcp',
    };
  });
}
