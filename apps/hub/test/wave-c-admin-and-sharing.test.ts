import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AdminAuditEntry,
  AdminUserOverview,
  HubSharedKeySummary,
  ProjectRecord,
  ThreadEvent,
  ThreadRecord,
  UserPublic,
} from '@cake/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubServer, type HubServerInstance } from '../src/server.js';
import { decryptSecret } from '../src/security/crypto.js';

function extractCookie(headers: Record<string, string | string[] | undefined>): string {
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

describe('Wave C: Full Admin Control Plane, Admin Assist, Shared AI Budget & Shared Project Threads', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];

  async function makeHub(enableMockModel = true): Promise<HubServerInstance> {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-wave-c-'));
    tempDirs.push(dataDir);
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      enableMockModel,
      config: { dataDir, masterKey: 'b'.repeat(64) },
      loginMaxAttempts: 50,
      loginWindowMs: 60_000,
    });
    servers.push(hub);
    return hub;
  }

  async function bootstrapAndInvite(
    hub: HubServerInstance,
    opts?: { monthlyBudgetUsd?: number | null; note?: string | null },
  ): Promise<{
    alice: UserPublic;
    aliceCookie: string;
    bob: UserPublic;
    bobCookie: string;
  }> {
    const bootRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'alice', password: 'alice-password-123' },
    });
    expect(bootRes.statusCode).toBe(201);
    const aliceCookie = extractCookie(bootRes.headers);
    const alice = (bootRes.json() as { user: UserPublic }).user;

    const inviteRes = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: aliceCookie },
      payload: {
        canUseHubDocker: false,
        ...(opts?.monthlyBudgetUsd !== undefined ? { monthlyBudgetUsd: opts.monthlyBudgetUsd } : {}),
        ...(opts?.note !== undefined ? { note: opts.note } : {}),
      },
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = (inviteRes.json() as { invite: { token: string } }).invite.token;

    const joinRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: { token: inviteToken, username: 'bob', password: 'bob-password-123' },
    });
    expect(joinRes.statusCode).toBe(201);
    const bobCookie = extractCookie(joinRes.headers);
    const bob = (joinRes.json() as { user: UserPublic }).user;

    return { alice, aliceCookie, bob, bobCookie };
  }

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('supports admin user overview, disable/enable, self-protection, reset links, self-service password change, session revocation, and offboarding', async () => {
    const hub = await makeHub();
    const { alice, aliceCookie, bob, bobCookie } = await bootstrapAndInvite(hub, {
      monthlyBudgetUsd: 12.5,
      note: 'Brother account',
    });

    expect(bob.monthlyBudgetUsd).toBe(12.5);
    expect(bob.disabled).toBe(false);

    // Non-admin cannot access any admin endpoint
    const nonAdminOverview = await hub.app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: { cookie: bobCookie },
    });
    expect(nonAdminOverview.statusCode).toBe(403);

    // Record a run & add a key for bob so overview metrics are non-zero
    await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: bobCookie },
      payload: { provider: 'openai', label: 'Bob Key', apiKey: 'sk-bob-test-12345678' },
    });
    await hub.runsLogger.recordRun({
      runId: 'run_bob_overview_1',
      timestamp: new Date().toISOString(),
      threadId: 'thr_fake',
      userId: bob.id,
      taskType: 'ask',
      agent: 'pi',
      model: 'openai/gpt-5',
      environment: 'none',
      mode: 'ask',
      durationMs: 50,
      tokensIn: 100,
      tokensCacheRead: 0,
      tokensOut: 50,
      costUsd: 1.25,
      outcome: 'pass',
      verificationTier: 'unverified',
      verifiedBy: null,
      lessonsApplied: [],
    });

    const overviewRes = await hub.app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: { cookie: aliceCookie },
    });
    expect(overviewRes.statusCode).toBe(200);
    const overviews = (overviewRes.json() as { users: AdminUserOverview[] }).users;
    const bobOverview = overviews.find((u) => u.id === bob.id);
    expect(bobOverview).toBeDefined();
    expect(bobOverview?.keyCount).toBe(1);
    expect(bobOverview?.monthSpendUsd).toBeCloseTo(1.25, 4);
    expect(bobOverview?.monthlyBudgetUsd).toBe(12.5);
    expect(bobOverview?.lastActiveAt).toBeTruthy();

    // Only admin cannot disable or demote themselves
    const selfDisable = await hub.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${alice.id}`,
      headers: { cookie: aliceCookie },
      payload: { disabled: true },
    });
    expect(selfDisable.statusCode).toBe(400);

    const selfDemote = await hub.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${alice.id}`,
      headers: { cookie: aliceCookie },
      payload: { isAdmin: false },
    });
    expect(selfDemote.statusCode).toBe(400);

    // Disable bob -> existing session fails immediately & login returns 403
    const disableBob = await hub.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${bob.id}`,
      headers: { cookie: aliceCookie },
      payload: { disabled: true },
    });
    expect(disableBob.statusCode).toBe(200);
    expect((disableBob.json() as { user: UserPublic }).user.disabled).toBe(true);

    const bobMeDisabled = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: bobCookie },
    });
    expect(bobMeDisabled.statusCode).toBe(401);

    const bobLoginDisabled = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: 'bob-password-123' },
    });
    expect(bobLoginDisabled.statusCode).toBe(403);

    // Re-enable bob and test self-service password change
    const enableBob = await hub.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${bob.id}`,
      headers: { cookie: aliceCookie },
      payload: { disabled: false },
    });
    expect(enableBob.statusCode).toBe(200);

    const bobLogin2 = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: 'bob-password-123' },
    });
    expect(bobLogin2.statusCode).toBe(200);
    const bobCookie2 = extractCookie(bobLogin2.headers);

    const wrongPassRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { cookie: bobCookie2 },
      payload: { currentPassword: 'wrong-password', newPassword: 'new-bob-password-123' },
    });
    expect(wrongPassRes.statusCode).toBe(401);

    const changePassRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { cookie: bobCookie2 },
      payload: { currentPassword: 'bob-password-123', newPassword: 'new-bob-password-123' },
    });
    expect(changePassRes.statusCode).toBe(200);

    // Current session stays alive after self-service password change
    const meStillValid = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: bobCookie2 },
    });
    expect(meStillValid.statusCode).toBe(200);

    // Admin generates 1-time reset link for bob
    const resetLinkRes = await hub.app.inject({
      method: 'POST',
      url: `/api/admin/users/${bob.id}/reset-link`,
      headers: { cookie: aliceCookie },
    });
    expect(resetLinkRes.statusCode).toBe(200);
    const resetToken = (resetLinkRes.json() as { token: string; expiresAt: string }).token;
    expect(resetToken).toBeTruthy();

    // Redeeming reset link updates password, invalidates old sessions, and issues a fresh session
    const redeemRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: resetToken, password: 'reset-bob-password-456' },
    });
    expect(redeemRes.statusCode).toBe(200);
    const bobCookie3 = extractCookie(redeemRes.headers);

    const oldSessionAfterReset = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: bobCookie2 },
    });
    expect(oldSessionAfterReset.statusCode).toBe(401);

    const newSessionAfterReset = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: bobCookie3 },
    });
    expect(newSessionAfterReset.statusCode).toBe(200);

    // Reusing reset token fails
    const reuseReset = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: resetToken, password: 'another-password-789' },
    });
    expect(reuseReset.statusCode).toBe(400);

    // Admin revokes bob's sessions
    const revokeSessionsRes = await hub.app.inject({
      method: 'POST',
      url: `/api/admin/users/${bob.id}/revoke-sessions`,
      headers: { cookie: aliceCookie },
    });
    expect(revokeSessionsRes.statusCode).toBe(200);
    expect((revokeSessionsRes.json() as { revokedCount: number }).revokedCount).toBeGreaterThanOrEqual(1);

    const afterAdminRevoke = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: bobCookie3 },
    });
    expect(afterAdminRevoke.statusCode).toBe(401);

    // Admin cannot delete self
    const deleteSelf = await hub.app.inject({
      method: 'DELETE',
      url: `/api/admin/users/${alice.id}`,
      headers: { cookie: aliceCookie },
    });
    expect(deleteSelf.statusCode).toBe(400);

    // Admin offboards bob
    const deleteBob = await hub.app.inject({
      method: 'DELETE',
      url: `/api/admin/users/${bob.id}`,
      headers: { cookie: aliceCookie },
    });
    expect(deleteBob.statusCode).toBe(200);

    const loginDeletedBob = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: 'reset-bob-password-456' },
    });
    expect(loginDeletedBob.statusCode).toBe(401);
  });

  it('supports Admin Assist ("View as User") with transparent audit log visible to target user', async () => {
    const hub = await makeHub();
    const { alice, aliceCookie, bob, bobCookie } = await bootstrapAndInvite(hub);

    // Bob creates a private project and private thread
    const bobProjRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: bobCookie },
      payload: { name: 'Bob Support Issue' },
    });
    expect(bobProjRes.statusCode).toBe(201);
    const bobProject = (bobProjRes.json() as { project: ProjectRecord }).project;

    const bobThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: bobCookie },
      payload: { title: 'Bob Help Thread', projectId: bobProject.id },
    });
    expect(bobThreadRes.statusCode).toBe(201);
    const bobThread = (bobThreadRes.json() as { thread: ThreadRecord }).thread;

    // Cannot assist self
    const selfAssist = await hub.app.inject({
      method: 'POST',
      url: '/api/admin/assist/start',
      headers: { cookie: aliceCookie },
      payload: { userId: alice.id },
    });
    expect(selfAssist.statusCode).toBe(400);

    // Alice starts Admin Assist as Bob
    const startAssist = await hub.app.inject({
      method: 'POST',
      url: '/api/admin/assist/start',
      headers: { cookie: aliceCookie },
      payload: { userId: bob.id },
    });
    expect(startAssist.statusCode).toBe(200);

    const statusDuring = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/status',
      headers: { cookie: aliceCookie },
    });
    expect(statusDuring.statusCode).toBe(200);
    const statusJson = statusDuring.json() as {
      user: UserPublic;
      assist: { active: boolean; realAdminUserId: string; targetUserId: string } | null;
    };
    expect(statusJson.user.id).toBe(bob.id);
    expect(statusJson.assist?.active).toBe(true);
    expect(statusJson.assist?.realAdminUserId).toBe(alice.id);
    expect(statusJson.assist?.targetUserId).toBe(bob.id);

    // Alice seamlessly sees Bob's threads and projects while assisting
    const threadsDuring = await hub.app.inject({
      method: 'GET',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
    });
    expect(threadsDuring.statusCode).toBe(200);
    expect(
      (threadsDuring.json() as { threads: ThreadRecord[] }).threads.map((t) => t.id),
    ).toContain(bobThread.id);

    // Admin routes STILL work while viewing as Bob
    const adminUsersDuring = await hub.app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: { cookie: aliceCookie },
    });
    expect(adminUsersDuring.statusCode).toBe(200);

    // Stop Admin Assist -> returns cleanly to Alice
    const stopAssist = await hub.app.inject({
      method: 'POST',
      url: '/api/admin/assist/stop',
      headers: { cookie: aliceCookie },
    });
    expect(stopAssist.statusCode).toBe(200);

    const statusAfter = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/status',
      headers: { cookie: aliceCookie },
    });
    expect((statusAfter.json() as { user: UserPublic; assist: unknown }).user.id).toBe(alice.id);
    expect((statusAfter.json() as { user: UserPublic; assist: unknown }).assist).toBeNull();

    // Target user Bob can inspect the audit log of admin actions targeting him
    const bobAuditRes = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/audit',
      headers: { cookie: bobCookie },
    });
    expect(bobAuditRes.statusCode).toBe(200);
    const bobAudit = (bobAuditRes.json() as { audit: AdminAuditEntry[] }).audit;
    expect(bobAudit.some((e) => e.action === 'admin_assist_started' && e.targetUserId === bob.id)).toBe(true);
    expect(bobAudit.some((e) => e.action === 'admin_assist_ended' && e.targetUserId === bob.id)).toBe(true);
  });

  it('enforces Hub shared AI key fallback, monthly budget caps, and key format testing without leaking secrets', async () => {
    const hub = await makeHub(false);
    const { aliceCookie, bob, bobCookie } = await bootstrapAndInvite(hub, {
      monthlyBudgetUsd: 0.01,
    });

    // Key format validation endpoint
    const badKeyTest = await hub.app.inject({
      method: 'POST',
      url: '/api/keys/test',
      headers: { cookie: bobCookie },
      payload: { provider: 'anthropic', apiKey: 'invalid-prefix-key-123' },
    });
    expect(badKeyTest.statusCode).toBe(200);
    expect(badKeyTest.json()).toMatchObject({ ok: false });

    const goodKeyTest = await hub.app.inject({
      method: 'POST',
      url: '/api/keys/test',
      headers: { cookie: bobCookie },
      payload: { provider: 'anthropic', apiKey: 'sk-ant-api03-valid-test-key-1234' },
    });
    expect(goodKeyTest.statusCode).toBe(200);
    expect(goodKeyTest.json()).toMatchObject({ ok: true });

    // Admin sets a Hub shared Anthropic key
    const sharedSecret = 'sk-ant-api03-hub-shared-family-key-9999';
    const upsertSharedRes = await hub.app.inject({
      method: 'POST',
      url: '/api/admin/shared-keys',
      headers: { cookie: aliceCookie },
      payload: {
        provider: 'anthropic',
        label: 'Family Claude',
        apiKey: sharedSecret,
        defaultMonthlyCapUsd: 10,
        enabled: true,
      },
    });
    expect(upsertSharedRes.statusCode).toBe(201);
    const sharedBodyText = upsertSharedRes.body;
    expect(sharedBodyText).not.toContain(sharedSecret);
    const sharedSummary = (upsertSharedRes.json() as { key: HubSharedKeySummary }).key;
    expect(sharedSummary.last4).toBe('9999');
    expect(sharedSummary.enabled).toBe(true);

    const statusAuthRes = await hub.app.inject({
      method: 'GET',
      url: '/api/auth/status',
      headers: { cookie: bobCookie },
    });
    expect((statusAuthRes.json() as { hasHubSharedKey: boolean }).hasHubSharedKey).toBe(true);

    // Verify encrypted at rest under 'hub-shared' HKDF scope
    const storedShared = await hub.store.getHubSharedKeyByProvider('anthropic');
    expect(storedShared).toBeDefined();
    expect(decryptSecret(hub.config.masterKey, 'hub-shared', storedShared!.encryptedValue)).toBe(
      sharedSecret,
    );

    // Bob creates a thread in auto mode and exceeds his $0.01 monthly cap
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: bobCookie },
      payload: { title: 'Shared Budget Test', model: 'auto' },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = (threadRes.json() as { thread: ThreadRecord }).thread.id;

    await hub.runsLogger.recordRun({
      runId: 'run_bob_spend_1',
      timestamp: new Date().toISOString(),
      threadId,
      userId: bob.id,
      taskType: 'ask',
      agent: 'pi',
      model: 'anthropic/claude-sonnet-4-6',
      environment: 'none',
      mode: 'ask',
      durationMs: 100,
      tokensIn: 50,
      tokensCacheRead: 0,
      tokensOut: 20,
      costUsd: 0.02,
      outcome: 'pass',
      verificationTier: 'unverified',
      verifiedBy: null,
      lessonsApplied: [],
    });

    const blockedMsgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: bobCookie },
      payload: { text: 'Hello using shared key!' },
    });
    expect(blockedMsgRes.statusCode).toBe(200);

    const threadAfterRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie: bobCookie },
    });
    const eventsAfter = (threadAfterRes.json() as { events: ThreadEvent[] }).events;
    const failedEvent = eventsAfter.find((e) => e.type === 'run_failed');
    expect(failedEvent).toBeDefined();
    expect((failedEvent as Extract<ThreadEvent, { type: 'run_failed' }>).payload.error).toBe(
      'Monthly shared AI allowance ($0.01) reached — add your own API key or ask your Hub admin.',
    );
  });

  it('allows project_members to read shared project threads and events while keeping private workers and keys isolated', async () => {
    const hub = await makeHub();
    const { alice, aliceCookie, bob, bobCookie } = await bootstrapAndInvite(hub);

    // Alice creates a private worker, a shared project, a shared-project thread, and an unshared private thread
    const aliceWorker = await hub.store.createWorker(alice.id, {
      id: 'wrk_alice_private',
      name: 'Alice Laptop',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\Users\\Alice\\Projects',
      publicKeyPem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAA=\n-----END PUBLIC KEY-----\n',
      fingerprint: 'fp-alice',
      status: 'offline',
      localPolicy: { allowRead: true, allowWrite: true, allowShell: false, allowBrowser: false, allowDesktop: false, allowNetwork: false, allowMcp: false },
      permissions: { read: 'allow', write: 'ask', shell: 'off', browser: 'off', desktop: 'off', network: 'off', mcp: 'off' },
      acpAgents: [],
      mcpServers: [],
    });

    const projRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: aliceCookie },
      payload: { name: 'Family Trip Planner' },
    });
    expect(projRes.statusCode).toBe(201);
    const project = (projRes.json() as { project: ProjectRecord }).project;

    const sharedThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: { title: 'Flight Ideas', projectId: project.id },
    });
    expect(sharedThreadRes.statusCode).toBe(201);
    const sharedThread = (sharedThreadRes.json() as { thread: ThreadRecord }).thread;
    await hub.store.appendThreadEvent(alice.id, sharedThread.id, 'user_message', {
      messageId: 'msg_shared_1',
      text: 'Let us compare flights to Tokyo',
      authorName: 'alice',
    });

    const privateThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: { title: 'Alice Private Diary' },
    });
    expect(privateThreadRes.statusCode).toBe(201);
    const privateThread = (privateThreadRes.json() as { thread: ThreadRecord }).thread;

    // Before adding Bob, Bob cannot see either thread
    const bobListBefore = await hub.app.inject({
      method: 'GET',
      url: '/api/threads',
      headers: { cookie: bobCookie },
    });
    expect((bobListBefore.json() as { threads: ThreadRecord[] }).threads).toEqual([]);

    // Alice adds Bob to project_members
    const addMemberRes = await hub.app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/members`,
      headers: { cookie: aliceCookie },
      payload: { username: 'bob' },
    });
    expect(addMemberRes.statusCode).toBe(201);

    // Bob now sees the shared project thread and its events, but NOT Alice's private thread or worker
    const bobListAfter = await hub.app.inject({
      method: 'GET',
      url: '/api/threads',
      headers: { cookie: bobCookie },
    });
    const bobThreadIds = (bobListAfter.json() as { threads: ThreadRecord[] }).threads.map((t) => t.id);
    expect(bobThreadIds).toContain(sharedThread.id);
    expect(bobThreadIds).not.toContain(privateThread.id);

    const bobGetShared = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${sharedThread.id}`,
      headers: { cookie: bobCookie },
    });
    expect(bobGetShared.statusCode).toBe(200);
    const sharedDetail = bobGetShared.json() as { thread: ThreadRecord; events: ThreadEvent[] };
    expect(sharedDetail.thread.id).toBe(sharedThread.id);
    expect(sharedDetail.events.some((e) => e.type === 'user_message')).toBe(true);

    const bobGetPrivate = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${privateThread.id}`,
      headers: { cookie: bobCookie },
    });
    expect(bobGetPrivate.statusCode).toBe(404);

    // Admin can list all workers across the Hub, revoke any worker, and Pause All Hub
    const adminWorkersRes = await hub.app.inject({
      method: 'GET',
      url: '/api/admin/workers',
      headers: { cookie: aliceCookie },
    });
    expect(adminWorkersRes.statusCode).toBe(200);
    expect(
      (adminWorkersRes.json() as { workers: Array<{ id: string; ownerUsername: string }> }).workers,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: aliceWorker.id, ownerUsername: 'alice' }),
      ]),
    );

    const adminPauseHub = await hub.app.inject({
      method: 'POST',
      url: '/api/admin/pause-all-hub',
      headers: { cookie: aliceCookie },
      payload: { paused: true },
    });
    expect(adminPauseHub.statusCode).toBe(200);
    expect(hub.eventHub.isPausedAll(alice.id)).toBe(true);
    expect(hub.eventHub.isPausedAll(bob.id)).toBe(true);

    const adminRevokeWorker = await hub.app.inject({
      method: 'POST',
      url: `/api/admin/workers/${aliceWorker.id}/revoke`,
      headers: { cookie: aliceCookie },
    });
    expect(adminRevokeWorker.statusCode).toBe(200);
    expect((adminRevokeWorker.json() as { worker: { status: string } }).worker.status).toBe(
      'revoked',
    );
  });
});
