import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HubServices } from '../src/routes/context.js';
import { registerSsoRoutes } from '../src/routes/sso.js';
import { decryptSecret } from '../src/security/crypto.js';
import { deriveSsoJwtKey, signCakeJwt, verifyCakeJwt } from '../src/security/sso-jwt.js';
import { createHubServer, type HubServerInstance } from '../src/server.js';

function extractCookie(headers: Record<string, string | string[] | number | undefined>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const item of list) {
    const match = /^cake_session=([^;]+)/.exec(item);
    if (match?.[1]) {
      return `cake_session=${match[1]}`;
    }
  }
  throw new Error('Missing cake_session cookie');
}

function toHubServices(hub: HubServerInstance, mcpFetchFn?: typeof fetch): HubServices {
  return {
    config: hub.config,
    store: hub.store,
    runsLogger: hub.runsLogger,
    eventHub: hub.eventHub,
    piEngine: hub.piEngine,
    workerGateway: hub.workerGateway,
    acpBridge: hub.acpBridge,
    approvalGate: hub.approvalGate,
    webPush: hub.webPush,
    knowledgeTree: hub.knowledgeTree,
    marketSync: hub.marketSync,
    loginRateLimiter: hub.loginRateLimiter,
    publicShareRateLimiter: hub.publicShareRateLimiter,
    mcpFetchFn,
  };
}

function makePkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return { verifier, challenge };
}

describe('Wave C2: Cake OAuth 2.0 + PKCE SSO & 1-Click Dash MCP Connect', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn().catch(() => undefined);
      }
    }
  });

  async function bootHub(options: {
    readonly defaultDashMcpUrl?: string | null;
    readonly defaultDashMcpName?: string | null;
    readonly nodeEnv?: string;
    readonly mcpFetchFn?: typeof fetch;
  } = {}) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-wc-sso-'));
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: crypto.randomBytes(32),
        secureCookies: false,
        nodeEnv: options.nodeEnv ?? 'test',
        instanceName: 'tctcl-test',
        instanceProfile: 'personal',
        defaultDashMcpUrl:
          options.defaultDashMcpUrl !== undefined
            ? options.defaultDashMcpUrl
            : 'https://dash.example.com/mcp',
        defaultDashMcpName:
          options.defaultDashMcpName !== undefined ? options.defaultDashMcpName : 'Dash',
        ...(options.nodeEnv === 'production' ? { bootstrapToken: 'test-bootstrap-secret' } : {}),
      },
      mcpFetchFn: options.mcpFetchFn,
    });

    cleanups.push(async () => {
      await hub.close();
      await fs.rm(dataDir, { recursive: true, force: true });
    });

    const bootRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: {
        username: 'luke',
        password: 'luke-password-123',
        ...(options.nodeEnv === 'production' ? { bootstrapToken: 'test-bootstrap-secret' } : {}),
      },
    });
    expect(bootRes.statusCode).toBe(201);
    const lukeCookie = extractCookie(bootRes.headers);
    const lukeUser = (bootRes.json() as { user: { id: string; username: string; isAdmin: boolean } })
      .user;

    const inviteRes = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: lukeCookie },
      payload: { canUseHubDocker: false },
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = (inviteRes.json() as { invite: { token: string } }).invite.token;

    const joinRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: { token: inviteToken, username: 'wa1ter', password: 'wa1ter-password-123' },
    });
    expect(joinRes.statusCode).toBe(201);
    const walterCookie = extractCookie(joinRes.headers);
    const walterUser = (
      joinRes.json() as { user: { id: string; username: string; isAdmin: boolean } }
    ).user;

    return { hub, lukeCookie, lukeUser, walterCookie, walterUser };
  }

  it('signs and verifies Cake HS256 JWTs with HKDF-derived key, audience, and expiry checks', () => {
    const masterKey = crypto.randomBytes(32);
    const derivedKey = deriveSsoJwtKey(masterKey);
    expect(derivedKey.length).toBe(32);
    expect(derivedKey.equals(masterKey)).toBe(false);

    const token = signCakeJwt(
      masterKey,
      {
        sub: 'usr_luke',
        username: 'luke',
        isAdmin: true,
        aud: 'cake-dash',
        scope: 'openid profile',
      },
      3600,
    );

    const verified = verifyCakeJwt(masterKey, token, 'cake-dash');
    expect(verified.iss).toBe('cake-hub');
    expect(verified.sub).toBe('usr_luke');
    expect(verified.username).toBe('luke');
    expect(verified.isAdmin).toBe(true);
    expect(verified.aud).toBe('cake-dash');
    expect(verified.scope).toBe('openid profile');
    expect(verified.exp - verified.iat).toBe(3600);

    // Tampered payload fails verification.
    const parts = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({
        iss: 'cake-hub',
        sub: 'usr_luke',
        username: 'luke',
        isAdmin: false,
        aud: 'cake-dash',
        iat: verified.iat,
        exp: verified.exp,
      }),
      'utf8',
    ).toString('base64url');
    expect(() => verifyCakeJwt(masterKey, `${parts[0]}.${forgedPayload}.${parts[2]}`)).toThrow(
      /signature/i,
    );

    // Tampered signature fails verification.
    const lastChar = parts[2]!.slice(-1);
    const flipped = lastChar === 'A' ? 'B' : 'A';
    const badSig = `${parts[2]!.slice(0, -1)}${flipped}`;
    expect(() => verifyCakeJwt(masterKey, `${parts[0]}.${parts[1]}.${badSig}`)).toThrow(
      /signature/i,
    );

    // Token signed with raw masterKey instead of HKDF-derived key must fail.
    const rawSignedInput = `${parts[0]}.${parts[1]}`;
    const rawSig = crypto
      .createHmac('sha256', masterKey)
      .update(rawSignedInput, 'utf8')
      .digest('base64url');
    expect(() => verifyCakeJwt(masterKey, `${rawSignedInput}.${rawSig}`)).toThrow(/signature/i);

    // Wrong audience fails verification.
    expect(() => verifyCakeJwt(masterKey, token, 'other-client')).toThrow(/audience/i);

    // Expired token fails verification.
    const expired = signCakeJwt(
      masterKey,
      { sub: 'usr_luke', username: 'luke', isAdmin: true, aud: 'cake-dash' },
      -10,
    );
    expect(() => verifyCakeJwt(masterKey, expired, 'cake-dash')).toThrow(/expired/i);
  });

  it('enforces trusted redirect origins, login redirect, PKCE exchange, single-use codes, and userinfo', async () => {
    const prevAllowed = process.env.CAKE_SSO_ALLOWED_ORIGINS;
    process.env.CAKE_SSO_ALLOWED_ORIGINS = 'https://dash.writeoff.industries';
    cleanups.push(async () => {
      if (prevAllowed === undefined) {
        delete process.env.CAKE_SSO_ALLOWED_ORIGINS;
      } else {
        process.env.CAKE_SSO_ALLOWED_ORIGINS = prevAllowed;
      }
    });

    const { hub, walterCookie, walterUser } = await bootHub({
      defaultDashMcpUrl: 'https://dash.example.com/mcp',
    });

    const pkce = makePkcePair();

    // 1. Untrusted redirect_uri rejected with 400 (including subdomain-prefix spoof).
    for (const badRedirect of [
      'https://evil.example/callback',
      'https://dash.example.com.evil.example/callback',
      'http://dash.example.com/callback',
      'javascript:alert(1)',
    ]) {
      const badRes = await hub.app.inject({
        method: 'GET',
        url: '/api/sso/authorize',
        query: {
          client_id: 'cake-dash',
          redirect_uri: badRedirect,
          state: 'st-1',
          code_challenge: pkce.challenge,
          code_challenge_method: 'S256',
          response_type: 'code',
        },
        headers: { cookie: walterCookie },
      });
      expect(badRes.statusCode).toBe(400);
    }

    // 2. Unauthenticated request with valid redirect_uri redirects to /?next=...
    const authorizeQuery = new URLSearchParams({
      client_id: 'cake-dash',
      redirect_uri: 'https://dash.example.com/auth/callback',
      state: 'xyz-state',
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      response_type: 'code',
    });
    const unauthRes = await hub.app.inject({
      method: 'GET',
      url: `/api/sso/authorize?${authorizeQuery.toString()}`,
    });
    expect(unauthRes.statusCode).toBe(302);
    const loginLocation = unauthRes.headers.location;
    expect(typeof loginLocation).toBe('string');
    expect(loginLocation!.startsWith('/?next=')).toBe(true);
    expect(decodeURIComponent(loginLocation!.slice('/?next='.length))).toContain(
      '/api/sso/authorize?',
    );

    // 3. Authenticated request issues 60s code and redirects to redirect_uri.
    const authRes = await hub.app.inject({
      method: 'GET',
      url: `/api/sso/authorize?${authorizeQuery.toString()}`,
      headers: { cookie: walterCookie },
    });
    expect(authRes.statusCode).toBe(302);
    const callbackUrl = new URL(authRes.headers.location as string);
    expect(callbackUrl.origin).toBe('https://dash.example.com');
    expect(callbackUrl.pathname).toBe('/auth/callback');
    expect(callbackUrl.searchParams.get('state')).toBe('xyz-state');
    const code = callbackUrl.searchParams.get('code');
    expect(code).toBeTruthy();

    // 4. Token endpoint rejects wrong code_verifier with 400.
    const wrongVerifierRes = await hub.app.inject({
      method: 'POST',
      url: '/api/sso/token',
      payload: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://dash.example.com/auth/callback',
        code_verifier: 'wrong-verifier-value',
        client_id: 'cake-dash',
      },
    });
    expect(wrongVerifierRes.statusCode).toBe(400);

    // 5. Token endpoint accepts valid PKCE verifier once.
    const tokenRes = await hub.app.inject({
      method: 'POST',
      url: '/api/sso/token',
      payload: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://dash.example.com/auth/callback',
        code_verifier: pkce.verifier,
        client_id: 'cake-dash',
      },
    });
    expect(tokenRes.statusCode).toBe(200);
    const tokenBody = tokenRes.json() as {
      access_token: string;
      token_type: string;
      expires_in: number;
      user: { id: string; username: string; isAdmin: boolean };
    };
    expect(tokenBody.token_type).toBe('Bearer');
    expect(tokenBody.expires_in).toBe(3600);
    expect(tokenBody.user).toEqual({
      id: walterUser.id,
      username: 'wa1ter',
      isAdmin: false,
    });

    // 6. Code replay is rejected with 400.
    const replayRes = await hub.app.inject({
      method: 'POST',
      url: '/api/sso/token',
      payload: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://dash.example.com/auth/callback',
        code_verifier: pkce.verifier,
        client_id: 'cake-dash',
      },
    });
    expect(replayRes.statusCode).toBe(400);

    // 7. Userinfo rejects missing/bad bearer tokens (401) and returns exact user info for valid token.
    const unauthInfo = await hub.app.inject({ method: 'GET', url: '/api/sso/userinfo' });
    expect(unauthInfo.statusCode).toBe(401);

    const badInfo = await hub.app.inject({
      method: 'GET',
      url: '/api/sso/userinfo',
      headers: { authorization: 'Bearer invalid.jwt.token' },
    });
    expect(badInfo.statusCode).toBe(401);

    const userinfoRes = await hub.app.inject({
      method: 'GET',
      url: '/api/sso/userinfo',
      headers: { authorization: `Bearer ${tokenBody.access_token}` },
    });
    expect(userinfoRes.statusCode).toBe(200);
    expect(userinfoRes.json()).toEqual({
      sub: walterUser.id,
      userId: walterUser.id,
      username: 'wa1ter',
      isAdmin: false,
      instance: {
        name: 'tctcl-test',
        profile: 'personal',
        requireZdrAdvisory: false,
        defaultDashMcpName: 'Dash',
        defaultDashMcpUrl: 'https://dash.example.com/mcp',
      },
    });

    // 8. Origin from CAKE_SSO_ALLOWED_ORIGINS is also accepted.
    const orgAllowedRes = await hub.app.inject({
      method: 'GET',
      url: '/api/sso/authorize',
      query: {
        client_id: 'writeoff-dash',
        redirect_uri: 'https://dash.writeoff.industries/sso/callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        response_type: 'code',
      },
      headers: { cookie: walterCookie },
    });
    expect(orgAllowedRes.statusCode).toBe(302);
    expect(orgAllowedRes.headers.location).toMatch(
      /^https:\/\/dash\.writeoff\.industries\/sso\/callback\?code=/,
    );
  });

  it('allows localhost redirects in dev/test and blocks unconfigured localhost redirects in production', async () => {
    const pkce = makePkcePair();

    const prodBoot = await bootHub({
      defaultDashMcpUrl: 'https://dash.example.com/mcp',
      nodeEnv: 'production',
    });
    const prodRes = await prodBoot.hub.app.inject({
      method: 'GET',
      url: '/api/sso/authorize',
      query: {
        client_id: 'cake-dash',
        redirect_uri: 'http://localhost:4100/callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        response_type: 'code',
      },
      headers: { cookie: prodBoot.lukeCookie },
    });
    expect(prodRes.statusCode).toBe(400);

    const devBoot = await bootHub({
      defaultDashMcpUrl: 'https://dash.example.com/mcp',
      nodeEnv: 'development',
    });
    const devRes = await devBoot.hub.app.inject({
      method: 'GET',
      url: '/api/sso/authorize',
      query: {
        client_id: 'cake-dash',
        redirect_uri: 'http://127.0.0.1:4100/callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        response_type: 'code',
      },
      headers: { cookie: devBoot.lukeCookie },
    });
    expect(devRes.statusCode).toBe(302);
    expect(devRes.headers.location).toMatch(/^http:\/\/127\.0\.0\.1:4100\/callback\?code=/);
  });

  it('mints 30-day dash-mcp-token and connects per-user Dash MCP with verified JWT bearer auth', async () => {
    const seenAuthHeaders: string[] = [];
    const mockMcpFetch: typeof fetch = async (_input, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.['Authorization']) {
        seenAuthHeaders.push(headers['Authorization']);
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 204 });
      }
      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id ?? 1,
            result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'dash' } },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-dash-1' },
          },
        );
      }
      if (body.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id ?? 2,
            result: {
              tools: [{ name: 'dash_list_modules', description: 'List modules for user' }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const { hub, lukeCookie, lukeUser, walterCookie, walterUser } = await bootHub({
      defaultDashMcpUrl: 'https://dash.example.com/mcp',
      defaultDashMcpName: 'tctcl Dash',
      mcpFetchFn: mockMcpFetch,
    });

    // Unauthenticated requests fail closed.
    const unauthToken = await hub.app.inject({ method: 'POST', url: '/api/sso/dash-mcp-token' });
    expect(unauthToken.statusCode).toBe(401);
    const unauthConnect = await hub.app.inject({
      method: 'POST',
      url: '/api/mcp/remote/connect-dash',
    });
    expect(unauthConnect.statusCode).toBe(401);

    // Direct 30-day dash-mcp-token minting.
    const dashTokenRes = await hub.app.inject({
      method: 'POST',
      url: '/api/sso/dash-mcp-token',
      headers: { cookie: walterCookie },
    });
    expect(dashTokenRes.statusCode).toBe(200);
    const dashTokenJson = dashTokenRes.json() as {
      token: string;
      token_type: string;
      expires_in: number;
      aud: string;
    };
    expect(dashTokenJson.token_type).toBe('Bearer');
    expect(dashTokenJson.expires_in).toBe(30 * 24 * 60 * 60);
    expect(dashTokenJson.aud).toBe('cake-dash-mcp');
    const directClaims = verifyCakeJwt(hub.config.masterKey, dashTokenJson.token, 'cake-dash-mcp');
    expect(directClaims.sub).toBe(walterUser.id);
    expect(directClaims.username).toBe('wa1ter');
    expect(directClaims.isAdmin).toBe(false);

    // 1-click connect for admin (Luke) and member (wa1ter).
    const lukeConnect = await hub.app.inject({
      method: 'POST',
      url: '/api/mcp/remote/connect-dash',
      headers: { cookie: lukeCookie },
    });
    expect(lukeConnect.statusCode).toBe(201);
    const lukeServer = (lukeConnect.json() as { server: { id: string; name: string; url: string } })
      .server;
    expect(lukeServer.name).toBe('tctcl Dash');
    expect(lukeServer.url).toBe('https://dash.example.com/mcp');

    const walterConnect = await hub.app.inject({
      method: 'POST',
      url: '/api/mcp/remote/connect-dash',
      headers: { cookie: walterCookie },
    });
    expect(walterConnect.statusCode).toBe(201);
    const walterServer = (
      walterConnect.json() as { server: { id: string; name: string; url: string } }
    ).server;
    expect(walterServer.id).not.toBe(lukeServer.id);

    // Verify encrypted stored tokens decrypt to verified per-user JWTs.
    const lukeStored = await hub.store.getRemoteMcpServerWithToken(lukeUser.id, lukeServer.id);
    expect(lukeStored?.encryptedAuthToken).toBeTruthy();
    const lukeRawJwt = decryptSecret(
      hub.config.masterKey,
      lukeUser.id,
      lukeStored!.encryptedAuthToken!,
    );
    const lukeClaims = verifyCakeJwt(hub.config.masterKey, lukeRawJwt, 'cake-dash-mcp');
    expect(lukeClaims.sub).toBe(lukeUser.id);
    expect(lukeClaims.username).toBe('luke');
    expect(lukeClaims.isAdmin).toBe(true);

    const walterStored = await hub.store.getRemoteMcpServerWithToken(
      walterUser.id,
      walterServer.id,
    );
    expect(walterStored?.encryptedAuthToken).toBeTruthy();
    const walterRawJwt = decryptSecret(
      hub.config.masterKey,
      walterUser.id,
      walterStored!.encryptedAuthToken!,
    );
    const walterClaims = verifyCakeJwt(hub.config.masterKey, walterRawJwt, 'cake-dash-mcp');
    expect(walterClaims.sub).toBe(walterUser.id);
    expect(walterClaims.username).toBe('wa1ter');
    expect(walterClaims.isAdmin).toBe(false);

    // Re-connecting Dash upserts instead of creating a duplicate entry.
    const walterReconnect = await hub.app.inject({
      method: 'POST',
      url: '/api/mcp/remote/connect-dash',
      headers: { cookie: walterCookie },
    });
    expect(walterReconnect.statusCode).toBe(201);
    const walterServers = await hub.store.listRemoteMcpServers(walterUser.id);
    expect(walterServers.length).toBe(1);
    expect(walterServers[0]?.id).toBe(walterServer.id);

    // Test remote MCP client sends standard Authorization: Bearer <jwt> cleanly.
    const testRes = await hub.app.inject({
      method: 'POST',
      url: `/api/mcp/servers/${walterServer.id}/test`,
      headers: { cookie: walterCookie },
    });
    expect(testRes.statusCode).toBe(200);
    const testBody = testRes.json() as {
      server: { lastStatus: string; toolCount: number };
      tools: Array<{ name: string }>;
    };
    expect(testBody.server.lastStatus).toBe('online');
    expect(testBody.server.toolCount).toBe(1);
    expect(testBody.tools[0]?.name).toBe('dash_list_modules');
    expect(seenAuthHeaders.length).toBeGreaterThanOrEqual(1);
    for (const authHeader of seenAuthHeaders) {
      expect(authHeader.startsWith('Bearer ')).toBe(true);
      const sentClaims = verifyCakeJwt(
        hub.config.masterKey,
        authHeader.slice('Bearer '.length),
        'cake-dash-mcp',
      );
      expect(sentClaims.sub).toBe(walterUser.id);
      expect(sentClaims.isAdmin).toBe(false);
    }
  });
});
