import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AdminAssistState, UserPublic } from '@cake/shared';
import type { PiEngine } from '../agent/pi-engine.js';
import type { RunsLogger } from '../agent/runs-log.js';
import type { HubConfig } from '../config.js';
import type { HubStore } from '../db/store.js';
import type { EventStreamHub } from '../events/stream.js';
import type { KnowledgeTree } from '../knowledge/tree.js';
import type { MarketSyncService } from '../learning/market-sync.js';
import type { WebPushService } from '../push/web-push.js';
import type { ApprovalGate } from '../security/approval-gate.js';
import { sha256Hex } from '../security/crypto.js';
import type { IpRateLimiter } from '../security/rate-limit.js';
import type { AcpBridge } from '../workers/acp-bridge.js';
import type { WorkerGateway } from '../workers/gateway.js';

export const SESSION_COOKIE_NAME = 'cake_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface HubServices {
  readonly config: HubConfig;
  readonly store: HubStore;
  readonly runsLogger: RunsLogger;
  readonly eventHub: EventStreamHub;
  readonly piEngine: PiEngine;
  readonly workerGateway: WorkerGateway;
  readonly acpBridge: AcpBridge;
  readonly approvalGate: ApprovalGate;
  readonly webPush: WebPushService;
  readonly knowledgeTree: KnowledgeTree;
  readonly marketSync: MarketSyncService;
  readonly loginRateLimiter: IpRateLimiter;
  readonly publicShareRateLimiter: IpRateLimiter;
  readonly mcpFetchFn?: typeof fetch | undefined;
}

export interface AuthContext {
  readonly user: UserPublic;
  readonly sessionId: string;
  readonly realAdminUser?: UserPublic | undefined;
  readonly assist?: AdminAssistState | undefined;
}

export interface AdminAuthContext extends AuthContext {
  readonly adminUser: UserPublic;
}

export function isHttpsRequest(request: FastifyRequest, config: HubConfig): boolean {
  if (config.secureCookies === true) {
    return true;
  }
  if (config.secureCookies === false) {
    return false;
  }
  const forwarded = request.headers['x-forwarded-proto'];
  if (typeof forwarded === 'string' && forwarded.split(',')[0]?.trim().toLowerCase() === 'https') {
    return true;
  }
  return request.protocol === 'https';
}

export function setSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  config: HubConfig,
  rawToken: string,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttpsRequest(request, config),
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  config: HubConfig,
): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttpsRequest(request, config),
  });
}

export async function getOptionalAuth(
  request: FastifyRequest,
  services: HubServices,
): Promise<AuthContext | undefined> {
  const token = request.cookies[SESSION_COOKIE_NAME];
  if (!token || token.trim() === '') {
    return undefined;
  }
  const tokenHash = sha256Hex(token);
  const found = await services.store.getSessionUser(tokenHash);
  if (!found) {
    return undefined;
  }
  if (found.user.disabled === true) {
    await services.store.deleteSession(found.session.id).catch(() => undefined);
    return undefined;
  }
  if (found.user.isAdmin === true && found.session.actingAsUserId) {
    const targetUser = await services.store.getUserById(found.session.actingAsUserId);
    if (targetUser) {
      return {
        user: targetUser,
        sessionId: found.session.id,
        realAdminUser: found.user,
        assist: {
          active: true,
          realAdminUserId: found.user.id,
          realAdminUsername: found.user.username,
          targetUserId: targetUser.id,
          targetUsername: targetUser.username,
          startedAt: found.session.assistStartedAt ?? found.session.createdAt,
        },
      };
    }
    await services.store.setSessionAssist(found.session.id, null).catch(() => undefined);
  }
  return { user: found.user, sessionId: found.session.id };
}

export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply,
  services: HubServices,
): Promise<AuthContext | undefined> {
  const auth = await getOptionalAuth(request, services);
  if (!auth) {
    await reply.status(401).send({ error: 'Unauthorized' });
    return undefined;
  }
  return auth;
}

export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  services: HubServices,
): Promise<AdminAuthContext | undefined> {
  const auth = await requireAuth(request, reply, services);
  if (!auth) {
    return undefined;
  }
  const adminUser = auth.realAdminUser ?? auth.user;
  if (!adminUser.isAdmin) {
    await reply.status(403).send({ error: 'Admin privileges required' });
    return undefined;
  }
  return { ...auth, adminUser };
}
