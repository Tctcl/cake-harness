#!/usr/bin/env node
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { detectLocalAcpAgents, installAcpAgent } from './acp-runner.js';
import { CakeWorkerClient } from './client.js';
import { loadOrCreateWorkerIdentity } from './identity.js';
import {
  isAcpBinaryAllowed,
  isAcpBinaryId,
  loadOrCreatePolicy,
  toPolicySummary,
} from './policy.js';
import { installWorkerService, uninstallWorkerService } from './service.js';
import {
  AUTO_UPDATE_INTERVAL_MS,
  checkAndApplyWorkerUpdate,
  isStandaloneBundlePath,
  UPDATE_RESTART_EXIT_CODE,
} from './updater.js';

function defaultStateDir(): string {
  return process.env.CAKE_WORKER_STATE_DIR ?? join(homedir(), '.cake-worker');
}

export function parseFlags(args: readonly string[]): {
  positional: string[];
  flags: Record<string, string>;
} {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg) continue;
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        flags[key] = arg.slice(eqIdx + 1);
        continue;
      }
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = 'true';
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function printUsage(): void {
  console.log(`cake-worker — Cake v2 outbound execution worker

Usage:
  cake-worker pair --hub <url> --code <6-digit> [--root <dir>] [--name <name>] [--kind pc|remote|docker] [--state-dir <dir>] [--no-start] [--no-auto-update]
  cake-worker start [--state-dir <dir>] [--hub <url>] [--root <dir>] [--name <name>] [--no-auto-update]
  cake-worker update [--hub <url>] [--state-dir <dir>]
  cake-worker service install [--state-dir <dir>] [--hub <url>]
  cake-worker service uninstall
  cake-worker status [--state-dir <dir>]

Environment variables (for headless / cloud workers):
  CAKE_HUB_URL                 Hub URL for pairing or connecting
  CAKE_PAIR_CODE               One-time 6-digit pairing code (auto-pairs on start if unpaired)
  CAKE_WORKER_NAME             Worker display name
  CAKE_WORKER_ROOT             Workspace root directory
  CAKE_WORKER_STATE_DIR        Worker state directory (default: ~/.cake-worker)
  CAKE_WORKER_NO_AUTO_UPDATE   Set to 1 to disable automatic self-updates
  CAKE_PREINSTALL_ACP          Comma-separated ACP agents to preinstall (e.g. opencode,claude)
`);
}

function resolveTargetBundlePath(stateDir: string): string {
  const runningScript = process.argv[1];
  if (isStandaloneBundlePath(runningScript) && runningScript) {
    return resolve(runningScript);
  }
  return join(stateDir, 'cake-worker.mjs');
}

function attachSignalShutdown(client: CakeWorkerClient, cleanup?: () => void): void {
  const shutdown = () => {
    cleanup?.();
    void client.stop().then(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

function startAutoUpdater(options: {
  client: CakeWorkerClient;
  hubUrl: string | undefined;
  flags: Record<string, string>;
}): () => void {
  const disabled =
    options.flags['no-auto-update'] === 'true' ||
    process.env.CAKE_WORKER_NO_AUTO_UPDATE === '1';
  const runningScript = process.argv[1];
  if (disabled || !isStandaloneBundlePath(runningScript) || !runningScript) {
    return () => {};
  }

  const targetScriptPath = resolve(runningScript);
  let checking = false;
  let stopped = false;

  const runCheck = async () => {
    if (checking || stopped) return;
    const effectiveHubUrl = options.hubUrl ?? options.client.getIdentity().hubUrl;
    if (!effectiveHubUrl) return;
    checking = true;
    try {
      const res = await checkAndApplyWorkerUpdate({
        hubUrl: effectiveHubUrl,
        targetScriptPath,
      });
      if (res.updated && !stopped) {
        stopped = true;
        console.log(
          `[cake-worker] Updated to ${res.version} (${res.latestSha256.slice(0, 8)}) — restarting...`,
        );
        await options.client.stop();
        process.exit(UPDATE_RESTART_EXIT_CODE);
      }
    } catch {
      // Transient update check failures must not interrupt active worker execution.
    } finally {
      checking = false;
    }
  };

  void runCheck();
  const timer = setInterval(() => {
    void runCheck();
  }, AUTO_UPDATE_INTERVAL_MS);
  timer.unref();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

async function runPreinstallAcp(stateDir: string, rootPath: string): Promise<void> {
  const raw = process.env.CAKE_PREINSTALL_ACP?.trim();
  if (!raw) {
    return;
  }

  const policy = loadOrCreatePolicy(stateDir, rootPath);
  const detected = detectLocalAcpAgents(stateDir);
  const requested = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const candidate of requested) {
    if (!isAcpBinaryId(candidate)) {
      console.warn(`[cake-worker] Skipping unknown CAKE_PREINSTALL_ACP agent: ${candidate}`);
      continue;
    }
    if (!isAcpBinaryAllowed(candidate, policy)) {
      console.warn(
        `[cake-worker] Skipping CAKE_PREINSTALL_ACP '${candidate}': blocked by localPolicy.allowedAcpBinaries`,
      );
      continue;
    }
    if (!policy.allowShell) {
      console.warn(
        `[cake-worker] Skipping CAKE_PREINSTALL_ACP '${candidate}': allowShell is false in localPolicy`,
      );
      continue;
    }
    const existing = detected.find((a) => a.id === candidate);
    if (existing?.available) {
      console.log(`[cake-worker] ACP '${candidate}' already installed (${existing.binaryPath})`);
      continue;
    }
    console.log(`[cake-worker] Pre-installing ACP '${candidate}'...`);
    const res = await installAcpAgent(candidate, { stateDir });
    if (res.ok) {
      console.log(
        `[cake-worker] Installed ACP '${candidate}'${res.installedPath ? ` at ${res.installedPath}` : ''}`,
      );
    } else {
      console.warn(`[cake-worker] Failed to pre-install ACP '${candidate}': ${res.error ?? 'unknown error'}`);
    }
  }
}

async function main(): Promise<void> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const command = positional[0];
  const stateDir = flags['state-dir'] ?? defaultStateDir();

  if (!command || command === 'help' || flags.help === 'true') {
    printUsage();
    return;
  }

  if (command === 'status') {
    const identity = loadOrCreateWorkerIdentity(stateDir);
    const policy = loadOrCreatePolicy(stateDir);
    const acpAgents = detectLocalAcpAgents(stateDir);
    console.log(
      JSON.stringify(
        {
          stateDir,
          workerId: identity.workerId ?? null,
          workerFingerprint: identity.fingerprint,
          hubUrl: identity.hubUrl ?? null,
          hubFingerprint: identity.hubFingerprint ?? null,
          policy: toPolicySummary(policy),
          acpAgents,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'update') {
    const identity = loadOrCreateWorkerIdentity(stateDir);
    const hubUrl = flags.hub ?? process.env.CAKE_HUB_URL ?? identity.hubUrl;
    if (!hubUrl) {
      console.error('Missing --hub <url> (worker is not paired yet and no --hub was provided)');
      process.exitCode = 1;
      return;
    }

    const targetScriptPath = resolveTargetBundlePath(stateDir);
    const res = await checkAndApplyWorkerUpdate({
      hubUrl,
      targetScriptPath,
    });
    if (res.updated) {
      console.log(
        `Updated cake-worker to ${res.version} (${res.latestSha256.slice(0, 8)}) at ${targetScriptPath}`,
      );
    } else {
      console.log(
        `cake-worker is already up to date (${res.version}, ${res.latestSha256.slice(0, 8)})`,
      );
    }
    return;
  }

  if (command === 'service') {
    const action = positional[1];
    if (action === 'install') {
      const hubUrl = flags.hub ?? process.env.CAKE_HUB_URL;
      const result = installWorkerService({
        stateDir,
        ...(hubUrl ? { hubUrl } : {}),
      });
      console.log(result.message);
      return;
    }
    if (action === 'uninstall') {
      const result = uninstallWorkerService({});
      console.log(result.message);
      return;
    }
    console.error(`Unknown service action: ${action ?? '(missing)'}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (command === 'pair') {
    const hubUrl = flags.hub ?? process.env.CAKE_HUB_URL;
    const code = flags.code ?? process.env.CAKE_PAIR_CODE;
    const rootPath = flags.root ?? process.env.CAKE_WORKER_ROOT ?? process.cwd();
    const workerName = flags.name ?? process.env.CAKE_WORKER_NAME ?? hostname();
    const kindRaw = flags.kind;
    const kind: 'pc' | 'remote' | 'docker' =
      kindRaw === 'remote' || kindRaw === 'docker' ? kindRaw : 'pc';
    const noStart = flags['no-start'] === 'true';

    if (!hubUrl || !code) {
      console.error('Missing required --hub <url> and --code <6-digit>');
      process.exitCode = 1;
      return;
    }

    const client = new CakeWorkerClient({
      stateDir,
      hubUrl,
      workerName,
      kind,
      rootPath,
      onConnected: ({ workerId, pausedAll }) => {
        console.log(`Connected to Hub as ${workerId} (pausedAll=${pausedAll})`);
      },
      onDisconnected: (reason) => {
        console.log(`Disconnected from Hub: ${reason}`);
      },
      onRevoked: (reason) => {
        console.error(`Worker revoked by Hub: ${reason}`);
      },
    });

    const result = await client.pair({
      hubUrl,
      code,
      workerName,
      kind,
      rootPath,
      onPending: (info) => {
        console.log(`Worker fingerprint: ${info.workerFingerprint}`);
        console.log(`Hub fingerprint:    ${info.hubFingerprint}`);
        console.log('Confirm pairing in the Cake Hub UI...');
      },
    });
    console.log(`Paired successfully! workerId=${result.workerId}`);

    if (noStart) {
      return;
    }

    console.log('Staying connected to Hub (press Ctrl+C to stop)...');
    const stopUpdater = startAutoUpdater({ client, hubUrl, flags });
    attachSignalShutdown(client, stopUpdater);
    try {
      await client.connect();
    } finally {
      stopUpdater();
    }
    return;
  }

  if (command === 'start') {
    const hubUrl = flags.hub ?? process.env.CAKE_HUB_URL;
    const rootPath = flags.root ?? process.env.CAKE_WORKER_ROOT;
    const workerName = flags.name ?? process.env.CAKE_WORKER_NAME;
    const pairCode = process.env.CAKE_PAIR_CODE;
    const kindRaw = flags.kind;
    const kind: 'pc' | 'remote' | 'docker' =
      kindRaw === 'remote' || kindRaw === 'docker' ? kindRaw : 'pc';

    await runPreinstallAcp(stateDir, rootPath ?? process.cwd());

    const client = new CakeWorkerClient({
      stateDir,
      ...(hubUrl ? { hubUrl } : {}),
      ...(workerName ? { workerName } : {}),
      ...(rootPath ? { rootPath } : {}),
      kind,
      onConnected: ({ workerId, pausedAll }) => {
        console.log(`Connected to Hub as ${workerId} (pausedAll=${pausedAll})`);
      },
      onDisconnected: (reason) => {
        console.log(`Disconnected from Hub: ${reason}`);
      },
      onRevoked: (reason) => {
        console.error(`Worker revoked by Hub: ${reason}`);
      },
    });

    const identity = client.getIdentity();
    if ((!identity.workerId || !identity.hubPublicKeyPem) && pairCode && hubUrl) {
      console.log(`Worker not yet paired; auto-pairing with ${hubUrl}...`);
      const pairResult = await client.pair({
        hubUrl,
        code: pairCode,
        rootPath: rootPath ?? process.cwd(),
        kind,
        ...(workerName ? { workerName } : {}),
        onPending: (info) => {
          console.log(`Worker fingerprint: ${info.workerFingerprint}`);
          console.log(`Hub fingerprint:    ${info.hubFingerprint}`);
          console.log('Confirm pairing in the Cake Hub UI...');
        },
      });
      console.log(`Auto-paired successfully! workerId=${pairResult.workerId}`);
    }

    const stopUpdater = startAutoUpdater({ client, hubUrl, flags });
    attachSignalShutdown(client, stopUpdater);
    try {
      await client.connect();
    } finally {
      stopUpdater();
    }
    return;
  }

  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
