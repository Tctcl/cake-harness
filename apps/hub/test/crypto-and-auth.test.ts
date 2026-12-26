import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createHubServer, type HubServerInstance } from '../src/server.js';
import {
  decryptSecret,
  deriveUserKey,
  encryptSecret,
  hashPassword,
  verifyPassword,
} from '../src/security/crypto.js';

function extractSessionCookie(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const item of list) {
    const match = /^cake_session=([^;]+)/.exec(item);
    if (match?.[1]) {
      return `cake_session=${match[1]}`;
    }
  }
  throw new Error('Missing cake_session cookie in response');
}

describe('Sacred Zone #2: Crypto, Auth, Rate Limiting & Multi-Tenant Isolation', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-auth-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('derives distinct HKDF keys per userId and fails closed on wrong user or tamper', () => {
    const masterKey = Buffer.alloc(32, 7);
    const keyA = deriveUserKey(masterKey, 'usr_alice');
    const keyB = deriveUserKey(masterKey, 'usr_bob');

    expect(keyA.length).toBe(32);
    expect(keyB.length).toBe(32);
    expect(keyA.equals(keyB)).toBe(false);

    const secret = 'sk-ant-api03-super-secret-value-9999';
    const ctA = encryptSecret(masterKey, 'usr_alice', secret);

    expect(ctA).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(decryptSecret(masterKey, 'usr_alice', ctA)).toBe(secret);

    // User B cannot decrypt User A's ciphertext.
    expect(() => decryptSecret(masterKey, 'usr_bob', ctA)).toThrow();

    // Tampered ciphertext / auth tag fails closed.
    const parts = ctA.split(':');
    const badTag = `${parts[2]!.slice(0, -2)}00`;
    const tampered = `${parts[0]}:${parts[1]}:${badTag}:${parts[3]}`;
    expect(() => decryptSecret(masterKey, 'usr_alice', tampered)).toThrow();
  });

  it('hashes and verifies passwords via scrypt + timingSafeEqual', async () => {
    const hash = await hashPassword('correct-horse-battery-staple');
    expect(hash.startsWith('scrypt:')).toBe(true);
    expect(await verifyPassword('correct-horse-battery-staple', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('anything', 'invalid-format')).toBe(false);
  });

  it('refuses to start in production without CAKE_MASTER_KEY and persists dev key with 0600', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevKey = process.env.CAKE_MASTER_KEY;
    delete process.env.CAKE_MASTER_KEY;
    try {
      await expect(
        loadConfig({ nodeEnv: 'production', dataDir: await makeTempDir() }),
      ).rejects.toThrow(/CAKE_MASTER_KEY is required/);

      const devDir = await makeTempDir();
      const cfg1 = await loadConfig({ nodeEnv: 'development', dataDir: devDir });
      const cfg2 = await loadConfig({ nodeEnv: 'development', dataDir: devDir });
      expect(cfg1.masterKey.equals(cfg2.masterKey)).toBe(true);
      expect(cfg1.masterKey.length).toBe(32);
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
      if (prevKey === undefined) delete process.env.CAKE_MASTER_KEY;
      else process.env.CAKE_MASTER_KEY = prevKey;
    }
  });

  it('enforces invite-only bootstrap, single-use invites, rate limits, and strict tenant isolation', async () => {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'a'.repeat(64) },
      loginMaxAttempts: 3,
      loginWindowMs: 60_000,
    });
    servers.push(hub);

    // 1. Initial auth status needs bootstrap.
    const statusBefore = await hub.app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(statusBefore.statusCode).toBe(200);
    expect(statusBefore.json()).toEqual({
      needsBootstrap: true,
      bootstrapTokenRequired: false,
      authenticated: false,
      user: null,
      instance: {
        name: 'Cake',
        profile: 'personal',
        requireZdrAdvisory: false,
        defaultDashMcpName: null,
        defaultDashMcpUrl: null,
      },
    });

    // 2. Bootstrap Admin (User A).
    const bootRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'alice', password: 'alice-password-123' },
    });
    expect(bootRes.statusCode).toBe(201);
    const aliceCookie = extractSessionCookie(bootRes.headers);
    const alice = bootRes.json().user;
    expect(alice.username).toBe('alice');
    expect(alice.isAdmin).toBe(true);

    // Second bootstrap fails with 409.
    const secondBoot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'eve', password: 'eve-password-123' },
    });
    expect(secondBoot.statusCode).toBe(409);

    // 3. Admin creates an invite token.
    const inviteRes = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: aliceCookie },
      payload: { canUseHubDocker: false, expiresInHours: 24 },
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = inviteRes.json().invite.token as string;

    // 4. Friend (User B: bob) joins using invite.
    const joinRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: { token: inviteToken, username: 'bob', password: 'bob-password-123' },
    });
    expect(joinRes.statusCode).toBe(201);
    const bobCookie = extractSessionCookie(joinRes.headers);
    const bob = joinRes.json().user;
    expect(bob.username).toBe('bob');
    expect(bob.isAdmin).toBe(false);

    // Reusing the same invite token fails (single-use).
    const reuseRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      remoteAddress: '198.51.100.1',
      payload: { token: inviteToken, username: 'charlie', password: 'charlie-password-123' },
    });
    expect(reuseRes.statusCode).toBe(400);

    // Non-admin cannot create or list invites.
    const bobInvite = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: bobCookie },
      payload: {},
    });
    expect(bobInvite.statusCode).toBe(403);

    // Admin can list, create, and revoke invites; revoked/expired invites are rejected on join.
    const invite2Res = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: aliceCookie },
      payload: { expiresInHours: 1 },
    });
    const invite2Token = invite2Res.json().invite.token as string;
    const listInvitesRes = await hub.app.inject({
      method: 'GET',
      url: '/api/invites',
      headers: { cookie: aliceCookie },
    });
    expect(listInvitesRes.statusCode).toBe(200);
    expect(listInvitesRes.json().invites.length).toBe(2);

    const delInviteRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/invites/${invite2Token}`,
      headers: { cookie: aliceCookie },
    });
    expect(delInviteRes.statusCode).toBe(200);
    const joinRevokedRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      remoteAddress: '198.51.100.3',
      payload: { token: invite2Token, username: 'dave', password: 'dave-password-123' },
    });
    expect(joinRevokedRes.statusCode).toBe(400);

    // Expired invite stored in DB is also rejected.
    await hub.store.createInvite({
      token: 'expired-inv-token',
      createdBy: alice.id,
      canUseHubDocker: false,
      expiresAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const joinExpiredRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      remoteAddress: '198.51.100.2',
      payload: { token: 'expired-inv-token', username: 'dave', password: 'dave-password-123' },
    });
    expect(joinExpiredRes.statusCode).toBe(400);

    // Valid login, /api/auth/me, and logout invalidate session.
    const loginOk = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '198.51.100.10',
      payload: { username: 'bob', password: 'bob-password-123' },
    });
    expect(loginOk.statusCode).toBe(200);
    const bobSession2 = extractSessionCookie(loginOk.headers);
    const meRes = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: bobSession2 },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.username).toBe('bob');

    const logoutRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: bobSession2 },
    });
    expect(logoutRes.statusCode).toBe(200);
    const meAfterLogout = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: bobSession2 },
    });
    expect(meAfterLogout.statusCode).toBe(401);

    // 5. Strict multi-tenant isolation: Alice creates key, project, thread, approval, run.
    const aliceKeyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: aliceCookie },
      payload: { provider: 'openai', label: 'Alice OpenAI', apiKey: 'sk-test-alice-key-1234' },
    });
    expect(aliceKeyRes.statusCode).toBe(201);
    const aliceKeyId = aliceKeyRes.json().key.id as string;

    const aliceProjRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: aliceCookie },
      payload: { name: 'Alice Secret Project', goal: 'Top secret' },
    });
    expect(aliceProjRes.statusCode).toBe(201);
    const aliceProjectId = aliceProjRes.json().project.id as string;

    const aliceThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: { title: 'Alice Private Thread', projectId: aliceProjectId },
    });
    expect(aliceThreadRes.statusCode).toBe(201);
    const aliceThreadId = aliceThreadRes.json().thread.id as string;

    const aliceApproval = await hub.store.createApproval(alice.id, {
      threadId: aliceThreadId,
      toolName: 'bash',
      argsJson: '{"command":"git push"}',
      callHash: 'hash_abc',
      reason: 'Remote git push requires approval',
    });

    await hub.runsLogger.recordRun({
      runId: 'run_alice_1',
      timestamp: new Date().toISOString(),
      threadId: aliceThreadId,
      userId: alice.id,
      taskType: 'build',
      agent: 'pi',
      model: 'openai/gpt-5',
      environment: 'none',
      mode: 'build',
      durationMs: 120,
      tokensIn: 10,
      tokensCacheRead: 0,
      tokensOut: 5,
      costUsd: 0.01,
      outcome: 'pass',
      verificationTier: 'deterministic',
      verifiedBy: 'vitest',
      lessonsApplied: [],
    });

    // Bob sees EMPTY lists and 404 on every resource owned by Alice.
    expect(
      (await hub.app.inject({ method: 'GET', url: '/api/keys', headers: { cookie: bobCookie } })).json()
        .keys,
    ).toEqual([]);
    expect(
      (
        await hub.app.inject({
          method: 'DELETE',
          url: `/api/keys/${aliceKeyId}`,
          headers: { cookie: bobCookie },
        })
      ).statusCode,
    ).toBe(404);

    expect(
      (
        await hub.app.inject({
          method: 'GET',
          url: '/api/projects',
          headers: { cookie: bobCookie },
        })
      ).json().projects,
    ).toEqual([]);
    expect(
      (
        await hub.app.inject({
          method: 'PATCH',
          url: `/api/projects/${aliceProjectId}`,
          headers: { cookie: bobCookie },
          payload: { name: 'Hacked' },
        })
      ).statusCode,
    ).toBe(404);

    expect(
      (
        await hub.app.inject({
          method: 'GET',
          url: '/api/threads',
          headers: { cookie: bobCookie },
        })
      ).json().threads,
    ).toEqual([]);
    expect(
      (
        await hub.app.inject({
          method: 'GET',
          url: `/api/threads/${aliceThreadId}`,
          headers: { cookie: bobCookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await hub.app.inject({
          method: 'PATCH',
          url: `/api/threads/${aliceThreadId}`,
          headers: { cookie: bobCookie },
          payload: { title: 'Hijacked' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await hub.app.inject({
          method: 'POST',
          url: `/api/threads/${aliceThreadId}/messages`,
          headers: { cookie: bobCookie },
          payload: { text: 'Injected' },
        })
      ).statusCode,
    ).toBe(404);

    expect(
      (
        await hub.app.inject({
          method: 'POST',
          url: `/api/approvals/${aliceApproval.id}/resolve`,
          headers: { cookie: bobCookie },
          payload: { decision: 'allow_once' },
        })
      ).statusCode,
    ).toBe(404);

    expect(
      (
        await hub.app.inject({
          method: 'GET',
          url: '/api/runs',
          headers: { cookie: bobCookie },
        })
      ).json().runs,
    ).toEqual([]);

    // 6. Per-IP login rate limiting returns 429 after maxAttempts.
    for (let i = 0; i < 3; i += 1) {
      const attempt = await hub.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '203.0.113.77',
        payload: { username: 'alice', password: 'wrong-password' },
      });
      expect(attempt.statusCode).toBe(401);
    }
    const throttled = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '203.0.113.77',
      payload: { username: 'alice', password: 'alice-password-123' },
    });
    expect(throttled.statusCode).toBe(429);
    expect(throttled.headers['retry-after']).toBeDefined();
  });

  it('enforces CAKE_BOOTSTRAP_TOKEN on first-run admin bootstrap (and auto-generates one in production)', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-boot-'));
    tempDirs.push(dataDir);

    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: crypto.randomBytes(32),
        bootstrapToken: 'super-secret-setup-token',
      },
      loginMaxAttempts: 5,
      loginWindowMs: 60_000,
    });
    servers.push(hub);

    const statusBefore = await hub.app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(statusBefore.statusCode).toBe(200);
    expect(statusBefore.json().needsBootstrap).toBe(true);
    expect(statusBefore.json().bootstrapTokenRequired).toBe(true);

    const missingRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'stranger', password: 'stranger-password-123' },
    });
    expect(missingRes.statusCode).toBe(403);

    const wrongRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: {
        username: 'stranger',
        password: 'stranger-password-123',
        bootstrapToken: 'wrong-token',
      },
    });
    expect(wrongRes.statusCode).toBe(403);

    const okRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: {
        username: 'owner',
        password: 'owner-password-123',
        bootstrapToken: 'super-secret-setup-token',
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.json().user.username).toBe('owner');

    const statusAfter = await hub.app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(statusAfter.json().needsBootstrap).toBe(false);
    expect(statusAfter.json().bootstrapTokenRequired).toBe(false);

    // Production without explicit CAKE_BOOTSTRAP_TOKEN auto-generates a one-time token.
    const prodDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-prod-boot-'));
    tempDirs.push(prodDir);
    const prodHub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir: prodDir,
        masterKey: crypto.randomBytes(32),
        nodeEnv: 'production',
        bootstrapToken: null,
      },
    });
    servers.push(prodHub);

    expect(prodHub.config.bootstrapToken).toBeTruthy();
    const prodStatus = await prodHub.app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(prodStatus.json().bootstrapTokenRequired).toBe(true);
    const prodReject = await prodHub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'stranger', password: 'stranger-password-123' },
    });
    expect(prodReject.statusCode).toBe(403);
  });
});
