import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { PiEngine } from './agent/pi-engine.js';
import { RunsLogger } from './agent/runs-log.js';
import { loadConfig, type ConfigOverrides, type HubConfig } from './config.js';
import { HubStore } from './db/store.js';
import { EventStreamHub } from './events/stream.js';
import { KnowledgeTree } from './knowledge/tree.js';
import { MarketSyncService } from './learning/market-sync.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerSsoRoutes } from './routes/sso.js';
import { registerArtifactsRoutes } from './routes/artifacts.js';
import { registerChangesRoutes } from './routes/changes.js';
import type { HubServices } from './routes/context.js';
import { registerEndpointsRoutes } from './routes/endpoints.js';
import { registerEventsRoutes } from './routes/events.js';
import { registerInstallerRoutes } from './routes/installer.js';
import { registerKeysRoutes } from './routes/keys.js';
import { registerLearningRoutes } from './routes/learning.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { registerProjectsRoutes } from './routes/projects.js';
import { registerPushRoutes } from './routes/push.js';
import { registerRunsRoutes } from './routes/runs.js';
import { registerSharingRoutes } from './routes/sharing.js';
import { registerThreadsRoutes } from './routes/threads.js';
import { registerWorkersRoutes } from './routes/workers.js';
import { WebPushService, type PushSender } from './push/web-push.js';
import { ApprovalGate } from './security/approval-gate.js';
import { IpRateLimiter } from './security/rate-limit.js';
import { AcpBridge } from './workers/acp-bridge.js';
import { CloudEnvManager, type DockerRequestFn } from './workers/cloud-env-manager.js';
import { WorkerGateway } from './workers/gateway.js';

export interface CreateHubServerOptions {
  readonly config?: ConfigOverrides | undefined;
  readonly sqlitePath?: string | undefined;
  readonly enableMockModel?: boolean | undefined;
  readonly mockTokensPerSecond?: number | undefined;
  readonly loginMaxAttempts?: number | undefined;
  readonly loginWindowMs?: number | undefined;
  readonly shareMaxAttempts?: number | undefined;
  readonly shareWindowMs?: number | undefined;
  readonly logger?: boolean | undefined;
  readonly pushSender?: PushSender | undefined;
  readonly marketFetchFn?: typeof fetch | undefined;
  readonly webFetchFn?: typeof fetch | undefined;
  readonly mcpFetchFn?: typeof fetch | undefined;
  readonly dockerRequest?: DockerRequestFn | undefined;
}

export interface HubServerInstance {
  readonly app: FastifyInstance;
  readonly config: HubConfig;
  readonly store: HubStore;
  readonly runsLogger: RunsLogger;
  readonly eventHub: EventStreamHub;
  readonly piEngine: PiEngine;
  readonly workerGateway: WorkerGateway;
  readonly cloudEnvManager: CloudEnvManager;
  readonly acpBridge: AcpBridge;
  readonly approvalGate: ApprovalGate;
  readonly webPush: WebPushService;
  readonly knowledgeTree: KnowledgeTree;
  readonly marketSync: MarketSyncService;
  readonly loginRateLimiter: IpRateLimiter;
  readonly publicShareRateLimiter: IpRateLimiter;
  close(): Promise<void>;
}

/**
 * Builds and initializes a complete Cake v2 Hub Fastify server instance.
 */
export async function createHubServer(
  options: CreateHubServerOptions = {},
): Promise<HubServerInstance> {
  const loadedConfig = await loadConfig(options.config);

  const store = await HubStore.open({
    databaseUrl: loadedConfig.databaseUrl,
    sqlitePath: options.sqlitePath,
    dataDir: loadedConfig.dataDir,
  });

  let bootstrapToken = loadedConfig.bootstrapToken;
  if (loadedConfig.nodeEnv === 'production' && bootstrapToken === null) {
    const existingUsers = await store.countUsers();
    if (existingUsers === 0) {
      bootstrapToken = crypto.randomBytes(24).toString('hex');
      console.warn(
        `[cake-hub] First-run setup token (required to create the initial admin account): ${bootstrapToken}`,
      );
    }
  }
  const config: HubConfig =
    bootstrapToken === loadedConfig.bootstrapToken
      ? loadedConfig
      : { ...loadedConfig, bootstrapToken };

  const runsLogger = new RunsLogger(store, config.dataDir);
  const eventHub = new EventStreamHub(store);
  const isEphemeral = options.sqlitePath === ':memory:' && !options.config?.dataDir;
  const webPush = await WebPushService.open({
    store,
    dataDir: config.dataDir,
    ephemeral: isEphemeral,
    sender: options.pushSender,
  });
  const approvalGate = new ApprovalGate({ store, eventHub, webPush });
  const knowledgeTree = new KnowledgeTree(config.dataDir);
  const marketSync = new MarketSyncService({
    dataDir: config.dataDir,
    fetchFn: options.marketFetchFn,
  });

  const workerGateway = await WorkerGateway.open({
    store,
    eventHub,
    dataDir: config.dataDir,
    ephemeralIdentity: isEphemeral,
  });

  const piEngine = await PiEngine.open({
    store,
    runsLogger,
    eventHub,
    workerGateway,
    approvalGate,
    webPush,
    knowledgeTree,
    marketSync,
    masterKey: config.masterKey,
    enableMockModel: options.enableMockModel,
    mockTokensPerSecond: options.mockTokensPerSecond,
    webFetchFn: options.webFetchFn,
    mcpFetchFn: options.mcpFetchFn,
    requireZdrAdvisory: config.instanceProfile === 'business',
  });

  const cloudEnvManager = new CloudEnvManager({
    dockerRequest: options.dockerRequest,
  });

  const acpBridge = new AcpBridge({
    store,
    runsLogger,
    eventHub,
    workerGateway,
    approvalGate,
    webPush,
  });

  const loginRateLimiter = new IpRateLimiter(
    options.loginMaxAttempts ?? 10,
    options.loginWindowMs ?? 60_000,
  );
  const publicShareRateLimiter = new IpRateLimiter(
    options.shareMaxAttempts ?? 60,
    options.shareWindowMs ?? 60_000,
  );

  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: true,
  });

  workerGateway.attachServer(app.server);

  await app.register(fastifyCookie);

  const services: HubServices = {
    config,
    store,
    runsLogger,
    eventHub,
    piEngine,
    workerGateway,
    acpBridge,
    approvalGate,
    webPush,
    knowledgeTree,
    marketSync,
    loginRateLimiter,
    publicShareRateLimiter,
    mcpFetchFn: options.mcpFetchFn,
  };

  app.get('/api/health', async () => ({
    ok: true,
    status: 'ok',
    timestamp: new Date().toISOString(),
  }));

  registerAuthRoutes(app, services);
  registerSsoRoutes(app, services);
  registerAdminRoutes(app, services);
  registerKeysRoutes(app, services);
  registerEndpointsRoutes(app, services);
  registerProjectsRoutes(app, services);
  registerThreadsRoutes(app, services);
  registerArtifactsRoutes(app, services);
  registerSharingRoutes(app, services);
  registerChangesRoutes(app, services);
  registerRunsRoutes(app, services);
  registerLearningRoutes(app, services);
  registerMcpRoutes(app, services);
  registerEventsRoutes(app, services);
  registerWorkersRoutes(app, services, cloudEnvManager);
  registerInstallerRoutes(app);
  registerPushRoutes(app, services);

  // Serve built SPA if WEB_DIST_DIR exists.
  const indexHtmlPath = path.join(config.webDistDir, 'index.html');
  if (fsSync.existsSync(config.webDistDir) && fsSync.existsSync(indexHtmlPath)) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/',
      wildcard: true,
    });

    app.setNotFoundHandler((request, reply) => {
      if (
        request.url.startsWith('/api/') ||
        request.url === '/api' ||
        request.url.startsWith('/downloads/') ||
        request.url.startsWith('/assets/')
      ) {
        return reply.status(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_request, reply) => {
      return reply.status(404).send({ error: 'Not found' });
    });
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    eventHub.closeAll();
    await acpBridge.close().catch(() => undefined);
    await workerGateway.close().catch(() => undefined);
    await app.close().catch(() => undefined);
    await piEngine.close().catch(() => undefined);
    await store.close().catch(() => undefined);
  };

  return {
    app,
    config,
    store,
    runsLogger,
    eventHub,
    piEngine,
    workerGateway,
    cloudEnvManager,
    acpBridge,
    approvalGate,
    webPush,
    knowledgeTree,
    marketSync,
    loginRateLimiter,
    publicShareRateLimiter,
    close,
  };
}
