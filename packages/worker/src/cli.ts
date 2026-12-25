#!/usr/bin/env node
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { detectLocalAcpAgents } from './acp-runner.js';
import { CakeWorkerClient } from './client.js';
import { loadOrCreateWorkerIdentity } from './identity.js';
import { loadOrCreatePolicy, toPolicySummary } from './policy.js';

function defaultStateDir(): string {
  return process.env.CAKE_WORKER_STATE_DIR ?? join(homedir(), '.cake-worker');
}

function parseFlags(args: readonly string[]): {
  positional: string[];
  flags: Record<string, string>;
} {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg) continue;
    if (arg.startsWith('--')) {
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
  cake-worker pair --hub <url> --code <6-digit> --root <dir> [--name <name>] [--kind pc|remote|docker] [--state-dir <dir>]
  cake-worker start [--state-dir <dir>] [--hub <url>]
  cake-worker status [--state-dir <dir>]
`);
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
    const acpAgents = detectLocalAcpAgents();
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

  if (command === 'pair') {
    const hubUrl = flags.hub;
    const code = flags.code;
    const rootPath = flags.root ?? process.cwd();
    const workerName = flags.name ?? hostname();
    const kindRaw = flags.kind;
    const kind: 'pc' | 'remote' | 'docker' =
      kindRaw === 'remote' || kindRaw === 'docker' ? kindRaw : 'pc';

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
    return;
  }

  if (command === 'start') {
    const client = new CakeWorkerClient({
      stateDir,
      ...(flags.hub ? { hubUrl: flags.hub } : {}),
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

    const shutdown = () => {
      void client.stop().then(() => process.exit(0));
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);

    await client.connect();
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
