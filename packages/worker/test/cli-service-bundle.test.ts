import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HubToWorkerMessage, WorkerToHubMessage } from '@cake/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  generateEd25519Keypair,
  installWorkerService,
  resolveWorkerServicePath,
  uninstallWorkerService,
} from '../src/index.js';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const workerRoot = resolve(__dirname, '..');
const bundlePath = join(workerRoot, 'dist', 'cake-worker-bundle.mjs');

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe('Worker Bundle, Auto-Connect Pairing & OS Background Service', () => {
  it('installs and uninstalls OS background service launchers for win32, darwin, and linux', () => {
    const sandbox = makeTempDir('cake-svc-');
    const stateDir = join(sandbox, 'state');
    const homeDir = join(sandbox, 'home');
    const appDataDir = join(sandbox, 'appdata');

    // Windows
    const winInstall = installWorkerService({
      platform: 'win32',
      stateDir,
      homeDir,
      appDataDir,
      hubUrl: 'https://cake.example.com',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      entryPath: 'C:\\cake\\cake-worker-bundle.mjs',
      skipActivation: true,
    });
    expect(winInstall.servicePath).toBe(
      resolveWorkerServicePath({ platform: 'win32', homeDir, appDataDir }),
    );
    expect(winInstall.servicePath).toContain(
      join('Start Menu', 'Programs', 'Startup', 'cake-worker-silent.vbs'),
    );
    const winContent = readFileSync(winInstall.servicePath, 'utf8');
    expect(winContent).toContain('WScript.Shell');
    expect(winContent).toContain('run-worker-loop.cmd');
    expect(winInstall.loopScriptPath).toBeTruthy();
    const loopContent = readFileSync(winInstall.loopScriptPath!, 'utf8');
    expect(loopContent).toContain('@echo off');
    expect(loopContent).toContain('start --state-dir');
    expect(loopContent).toContain('--hub "https://cake.example.com"');

    const winUninstall = uninstallWorkerService({
      platform: 'win32',
      homeDir,
      appDataDir,
      skipActivation: true,
    });
    expect(winUninstall.activated).toBe(true);
    expect(existsSync(winInstall.servicePath)).toBe(false);

    // macOS
    const macInstall = installWorkerService({
      platform: 'darwin',
      stateDir,
      homeDir,
      execPath: '/usr/local/bin/node',
      entryPath: '/usr/local/lib/cake-worker-bundle.mjs',
      skipActivation: true,
    });
    expect(macInstall.servicePath).toBe(join(homeDir, 'Library', 'LaunchAgents', 'dev.cake.worker.plist'));
    const macContent = readFileSync(macInstall.servicePath, 'utf8');
    expect(macContent).toContain('<string>dev.cake.worker</string>');
    expect(macContent).toContain('<key>RunAtLoad</key>');
    expect(macContent).toContain('<key>KeepAlive</key>');

    uninstallWorkerService({ platform: 'darwin', homeDir, skipActivation: true });
    expect(existsSync(macInstall.servicePath)).toBe(false);

    // Linux
    const linuxInstall = installWorkerService({
      platform: 'linux',
      stateDir,
      homeDir,
      execPath: '/usr/bin/node',
      entryPath: '/opt/cake/cake-worker-bundle.mjs',
      skipActivation: true,
    });
    expect(linuxInstall.servicePath).toBe(
      join(homeDir, '.config', 'systemd', 'user', 'cake-worker.service'),
    );
    const linuxContent = readFileSync(linuxInstall.servicePath, 'utf8');
    expect(linuxContent).toContain('[Unit]');
    expect(linuxContent).toContain('Restart=always');
    expect(linuxContent).toContain('WantedBy=default.target');

    uninstallWorkerService({ platform: 'linux', homeDir, skipActivation: true });
    expect(existsSync(linuxInstall.servicePath)).toBe(false);
  });

  it('runs standalone bundle from an isolated directory and auto-connects after pair unless --no-start is set', async () => {
    expect(existsSync(bundlePath)).toBe(true);

    const isolatedDir = makeTempDir('cake-bundle-iso-');
    const standaloneBundle = join(isolatedDir, 'cake-worker-bundle.mjs');
    copyFileSync(bundlePath, standaloneBundle);

    const helpRes = spawnSync(process.execPath, [standaloneBundle, 'help'], {
      cwd: isolatedDir,
      encoding: 'utf8',
    });
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('CAKE_PAIR_CODE');
    expect(helpRes.stdout).toContain('service install');

    // Test real pairing + auto-connect via CAKE_PAIR_CODE in `start` against a mock Hub
    const hubKeys = generateEd25519Keypair();
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolveReady) => wss.once('listening', () => resolveReady()));
    cleanups.push(() => new Promise<void>((res) => wss.close(() => res())));

    const addr = wss.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    let sawPairHello = false;
    let sawAuthHello = false;
    const connectedPromise = new Promise<void>((resolveConnected) => {
      wss.on('connection', (ws) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as WorkerToHubMessage;
          if (msg.type === 'pair_hello') {
            sawPairHello = true;
            expect(msg.code).toBe('654321');
            expect(msg.workerName).toBe('cloud-box');
            ws.send(
              JSON.stringify({
                type: 'pair_confirmed',
                workerId: 'wrk-cloud-1',
                hubPublicKeyPem: hubKeys.publicKeyPem,
                hubFingerprint: hubKeys.fingerprint,
              } satisfies HubToWorkerMessage),
            );
          } else if (msg.type === 'auth_hello') {
            sawAuthHello = true;
            ws.send(
              JSON.stringify({
                type: 'auth_challenge',
                nonce: 'cloud-nonce',
                hubPublicKeyPem: hubKeys.publicKeyPem,
                hubFingerprint: hubKeys.fingerprint,
              } satisfies HubToWorkerMessage),
            );
          } else if (msg.type === 'auth_response') {
            ws.send(
              JSON.stringify({
                type: 'auth_ok',
                workerId: 'wrk-cloud-1',
                pausedAll: false,
              } satisfies HubToWorkerMessage),
            );
            resolveConnected();
          }
        });
      });
    });

    const stateDir = join(isolatedDir, 'state');
    const wsDir = join(isolatedDir, 'workspace');
    mkdirSync(wsDir, { recursive: true });

    const child = spawn(process.execPath, [standaloneBundle, 'start', '--state-dir', stateDir], {
      cwd: isolatedDir,
      env: {
        ...process.env,
        CAKE_HUB_URL: `http://127.0.0.1:${port}`,
        CAKE_PAIR_CODE: '654321',
        CAKE_WORKER_NAME: 'cloud-box',
        CAKE_WORKER_ROOT: wsDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    cleanups.push(() => {
      if (!child.killed) child.kill();
    });

    let stdout = '';
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });

    await connectedPromise;
    expect(sawPairHello).toBe(true);
    expect(sawAuthHello).toBe(true);

    // Wait briefly for console output then stop cleanly
    await new Promise((r) => setTimeout(r, 100));
    expect(stdout).toContain('Auto-paired successfully! workerId=wrk-cloud-1');
    expect(stdout).toContain('Connected to Hub as wrk-cloud-1');
    child.kill();
  });

  it('keeps `cake-worker pair` connected after pair_confirmed unless --no-start is passed', async () => {
    const hubKeys = generateEd25519Keypair();
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolveReady) => wss.once('listening', () => resolveReady()));
    cleanups.push(() => new Promise<void>((res) => wss.close(() => res())));

    const addr = wss.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    let authHelloCount = 0;
    let resolveAutoConnect!: () => void;
    const autoConnectedPromise = new Promise<void>((res) => {
      resolveAutoConnect = res;
    });

    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as WorkerToHubMessage;
        if (msg.type === 'pair_hello') {
          ws.send(
            JSON.stringify({
              type: 'pair_confirmed',
              workerId: `wrk-pair-${msg.code}`,
              hubPublicKeyPem: hubKeys.publicKeyPem,
              hubFingerprint: hubKeys.fingerprint,
            } satisfies HubToWorkerMessage),
          );
        } else if (msg.type === 'auth_hello') {
          authHelloCount += 1;
          ws.send(
            JSON.stringify({
              type: 'auth_challenge',
              nonce: 'pair-nonce',
              hubPublicKeyPem: hubKeys.publicKeyPem,
              hubFingerprint: hubKeys.fingerprint,
            } satisfies HubToWorkerMessage),
          );
        } else if (msg.type === 'auth_response') {
          ws.send(
            JSON.stringify({
              type: 'auth_ok',
              workerId: msg.workerId,
              pausedAll: false,
            } satisfies HubToWorkerMessage),
          );
          resolveAutoConnect();
        }
      });
    });

    // 1. With --no-start, process exits right after pairing without auth_hello
    const noStartState = makeTempDir('cake-pair-nostart-');
    const noStartWs = makeTempDir('cake-pair-nostart-ws-');
    const noStartRes = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [
          bundlePath,
          'pair',
          '--hub',
          `http://127.0.0.1:${port}`,
          '--code',
          '111222',
          '--root',
          noStartWs,
          '--state-dir',
          noStartState,
          '--no-start',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let out = '';
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.on('close', (code) => resolve({ code, stdout: out }));
    });
    expect(noStartRes.code).toBe(0);
    expect(noStartRes.stdout).toContain('Paired successfully!');
    expect(authHelloCount).toBe(0);

    // 2. Without --no-start, process auto-connects after pair_confirmed and stays running
    const stayState = makeTempDir('cake-pair-stay-');
    const stayWs = makeTempDir('cake-pair-stay-ws-');
    const child = spawn(
      process.execPath,
      [
        bundlePath,
        'pair',
        '--hub',
        `http://127.0.0.1:${port}`,
        '--code',
        '333444',
        '--root',
        stayWs,
        '--state-dir',
        stayState,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    cleanups.push(() => {
      if (!child.killed) child.kill();
    });
    let stayOut = '';
    child.stdout.on('data', (d: Buffer) => {
      stayOut += d.toString('utf8');
    });

    await autoConnectedPromise;
    await new Promise((r) => setTimeout(r, 80));
    expect(authHelloCount).toBe(1);
    expect(stayOut).toContain('Connected to Hub as wrk-pair-333444');
    child.kill();
  });
});
