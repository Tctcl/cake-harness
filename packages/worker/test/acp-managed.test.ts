import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { HubToWorkerMessage, WorkerToHubMessage } from '@cake/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';
import {
  ACP_INSTALL_SPECS,
  AcpRunner,
  ActivityLog,
  buildAcpProfileEnv,
  CakeWorkerClient,
  createDefaultPolicy,
  detectLocalAcpAgents,
  generateEd25519Keypair,
  installAcpAgent,
  savePolicy,
  setAcpProfile,
  startAcpLogin,
} from '../src/index.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];
const originalPath = process.env.PATH;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFakeExecutable(dir: string, filename: string, content = 'stub'): string {
  const filePath = join(dir, filename);
  writeFileSync(filePath, content, 'utf8');
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o755);
  }
  return filePath;
}

function createFakeNodeCli(
  binDir: string,
  commandName: string,
  scriptName: string,
  jsBody: string,
): string {
  const scriptPath = join(binDir, scriptName);
  writeFileSync(scriptPath, jsBody, 'utf8');
  if (process.platform === 'win32') {
    return createFakeExecutable(
      binDir,
      `${commandName}.cmd`,
      `@"${process.execPath}" "${scriptPath}" %*\r\n`,
    );
  }
  return createFakeExecutable(
    binDir,
    commandName,
    `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
  );
}

afterEach(async () => {
  process.env.PATH = originalPath;
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function startMockHub(): Promise<{
  port: number;
  wss: WebSocketServer;
  hubKeys: ReturnType<typeof generateEd25519Keypair>;
}> {
  const hubKeys = generateEd25519Keypair();
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    wss.once('listening', () => {
      const addr = wss.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      cleanups.push(
        () =>
          new Promise<void>((res) => {
            wss.close(() => res());
          }),
      );
      resolve({ port, wss, hubKeys });
    });
  });
}

describe('Managed ACP Install, Native Login & Isolated Auth Profiles', () => {
  it('defines strict allowlist install specs and populates installable/auth/profiles metadata', () => {
    expect(ACP_INSTALL_SPECS.opencode).toMatchObject({
      installable: true,
      packageName: 'opencode-ai',
    });
    expect(ACP_INSTALL_SPECS.claude).toMatchObject({
      installable: true,
      packageName: '@zed-industries/claude-agent-acp',
    });
    expect(ACP_INSTALL_SPECS.gemini).toMatchObject({
      installable: true,
      packageName: '@google/gemini-cli',
    });
    expect(ACP_INSTALL_SPECS.codex).toMatchObject({
      installable: true,
      packageName: '@openai/codex',
    });
    expect(ACP_INSTALL_SPECS.agy.installable).toBe(false);
    expect(ACP_INSTALL_SPECS.agy.note).toContain('https://');
    expect(ACP_INSTALL_SPECS.copilot.installable).toBe(false);
    expect(ACP_INSTALL_SPECS.copilot.note).toContain('https://');
    expect(ACP_INSTALL_SPECS.grok.installable).toBe(false);
    expect(ACP_INSTALL_SPECS.grok.note).toContain('https://');

    const stateDir = makeTempDir('cake-acp-meta-');
    const emptyBin = makeTempDir('cake-empty-bin-');
    process.env.PATH = emptyBin;

    const initial = detectLocalAcpAgents(stateDir);
    const codexInit = initial.find((a) => a.id === 'codex');
    expect(codexInit?.installable).toBe(true);
    expect(codexInit?.profiles).toEqual(['default']);
    expect(codexInit?.activeProfile).toBe('default');
    expect(codexInit?.authHint).toBeTruthy();

    const agyInit = initial.find((a) => a.id === 'agy');
    expect(agyInit?.installable).toBe(false);
    expect(agyInit?.authStatus).toBe('unknown');

    // Creating and switching to a named profile checks credential file existence inside profile dir
    expect(() => setAcpProfile(stateDir, 'codex', 'work', false)).toThrow(/does not exist/);
    expect(() => setAcpProfile(stateDir, 'codex', '../escape', true)).toThrow(/Invalid ACP profile/);

    const afterCreate = setAcpProfile(stateDir, 'codex', 'work', true);
    const codexWork = afterCreate.find((a) => a.id === 'codex');
    expect(codexWork?.profiles).toEqual(['default', 'work']);
    expect(codexWork?.activeProfile).toBe('work');
    expect(codexWork?.authStatus).toBe('unauthenticated');

    const workAuthPath = join(stateDir, 'acp-profiles', 'codex', 'work', 'auth.json');
    writeFileSync(workAuthPath, '{"token":"dummy-not-read"}\n', 'utf8');

    const afterAuth = detectLocalAcpAgents(stateDir);
    expect(afterAuth.find((a) => a.id === 'codex')?.authStatus).toBe('authenticated');

    // Switching back to default restores default profile view
    const backDefault = setAcpProfile(stateDir, 'codex', 'default', false);
    expect(backDefault.find((a) => a.id === 'codex')?.activeProfile).toBe('default');
  });

  it('builds isolated profile env vars for non-default profiles and injects them into spawned ACP sessions', async () => {
    const stateDir = makeTempDir('cake-acp-env-state-');
    const binDir = makeTempDir('cake-acp-env-bin-');
    const wsDir = makeTempDir('cake-acp-env-ws-');

    const claudeEnv = buildAcpProfileEnv(stateDir, 'claude', 'work');
    expect(claudeEnv.CLAUDE_CONFIG_DIR).toBe(join(stateDir, 'acp-profiles', 'claude', 'work'));

    const geminiEnv = buildAcpProfileEnv(stateDir, 'gemini', 'personal');
    expect(geminiEnv.GEMINI_CLI_HOME).toBe(join(stateDir, 'acp-profiles', 'gemini', 'personal'));

    const opencodeEnv = buildAcpProfileEnv(stateDir, 'opencode', 'alt');
    expect(opencodeEnv.XDG_CONFIG_HOME).toBe(
      join(stateDir, 'acp-profiles', 'opencode', 'alt', 'config'),
    );
    expect(opencodeEnv.XDG_DATA_HOME).toBe(
      join(stateDir, 'acp-profiles', 'opencode', 'alt', 'data'),
    );

    const codexEnv = buildAcpProfileEnv(stateDir, 'codex', 'team');
    expect(codexEnv.CODEX_HOME).toBe(join(stateDir, 'acp-profiles', 'codex', 'team'));

    const defaultEnv = buildAcpProfileEnv(stateDir, 'codex', 'default', { BASE_ONLY: '1' });
    expect(defaultEnv.CODEX_HOME).toBeUndefined();
    expect(defaultEnv.BASE_ONLY).toBe('1');

    // Spawn fake opencode and verify isolated XDG env vars are received by child
    createFakeNodeCli(
      binDir,
      'opencode',
      'fake-opencode.mjs',
      [
        'console.log(JSON.stringify({',
        '  jsonrpc: "2.0",',
        '  method: "env_report",',
        '  params: {',
        '    xdgConfig: process.env.XDG_CONFIG_HOME,',
        '    xdgData: process.env.XDG_DATA_HOME',
        '  }',
        '}));',
      ].join('\n'),
    );
    process.env.PATH = `${binDir}${delimiter}${dirname(process.execPath)}`;

    setAcpProfile(stateDir, 'opencode', 'isolated', true);
    const policy = createDefaultPolicy(wsDir);
    const log = new ActivityLog(stateDir, () => 'w-env');

    const receivedRpc = await new Promise<{ params: { xdgConfig: string; xdgData: string } }>(
      (resolve) => {
        let resolvedRpc: { params: { xdgConfig: string; xdgData: string } } | null = null;
        const runner = new AcpRunner(
          () => policy,
          log,
          {
            onRpc: (_id, rpc) => {
              resolvedRpc = rpc as { params: { xdgConfig: string; xdgData: string } };
            },
            onClosed: () => {
              if (resolvedRpc) resolve(resolvedRpc);
            },
          },
          stateDir,
        );
        cleanups.push(() => runner.killAll());
        runner.spawnSession('acp_iso_1', 'opencode', wsDir);
      },
    );

    expect(receivedRpc.params.xdgConfig).toBe(
      join(stateDir, 'acp-profiles', 'opencode', 'isolated', 'config'),
    );
    expect(receivedRpc.params.xdgData).toBe(
      join(stateDir, 'acp-profiles', 'opencode', 'isolated', 'data'),
    );
  });

  it('installs allowlisted ACP packages via pnpm/npm and rejects non-installable agents', async () => {
    const blockedRes = await installAcpAgent('agy');
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toContain('https://antigravity.google');

    const binDir = makeTempDir('cake-install-bin-');
    const stateDir = makeTempDir('cake-install-state-');
    const argsLog = join(stateDir, 'pnpm-args.json');

    createFakeNodeCli(
      binDir,
      'pnpm',
      'fake-pnpm.mjs',
      [
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));`,
        "console.log('installed opencode-ai');",
      ].join('\n'),
    );
    createFakeNodeCli(
      binDir,
      'opencode',
      'fake-opencode.mjs',
      "console.log('ok');",
    );
    process.env.PATH = `${binDir}${delimiter}${dirname(process.execPath)}`;

    const res = await installAcpAgent('opencode', { stateDir });
    expect(res.ok).toBe(true);
    expect(res.output).toContain('installed opencode-ai');
    expect(res.installedPath).toBeTruthy();
    expect(JSON.parse(readFileSync(argsLog, 'utf8'))).toEqual(['add', '-g', 'opencode-ai']);
  });

  it('captures login URL and device code from startAcpLogin while letting background login finish and trigger onPolicyChanged', async () => {
    const binDir = makeTempDir('cake-login-bin-');
    const stateDir = makeTempDir('cake-login-state-');
    const markerFile = join(stateDir, 'login-finished.txt');

    createFakeNodeCli(
      binDir,
      'codex',
      'fake-codex.mjs',
      [
        "import { writeFileSync } from 'node:fs';",
        `const args = process.argv.slice(2);`,
        "console.log('Visit https://auth.example.com/device and enter code: WXYZ-9876');",
        'setTimeout(() => {',
        `  writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ args, codexHome: process.env.CODEX_HOME }));`,
        '  process.exit(0);',
        '}, 600);',
      ].join('\n'),
    );
    process.env.PATH = `${binDir}${delimiter}${dirname(process.execPath)}`;

    let policyChangedCount = 0;
    const challenge = await startAcpLogin('codex', 'work', {
      stateDir,
      timeoutMs: 5000,
      onPolicyChanged: () => {
        policyChangedCount += 1;
      },
    });

    expect(challenge.ok).toBe(true);
    expect(challenge.status).toBe('awaiting_browser');
    expect(challenge.profile).toBe('work');
    expect(challenge.authUrl).toBe('https://auth.example.com/device');
    expect(challenge.deviceCode).toBe('WXYZ-9876');

    // Wait for background process to complete and trigger onPolicyChanged
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const poll = setInterval(() => {
        if (existsSync(markerFile) && policyChangedCount > 0) {
          clearInterval(poll);
          resolve();
        } else if (Date.now() - started > 4000) {
          clearInterval(poll);
          reject(new Error('Background login did not complete in time'));
        }
      }, 30);
    });

    const recorded = JSON.parse(readFileSync(markerFile, 'utf8')) as {
      args: string[];
      codexHome: string;
    };
    expect(recorded.args).toEqual(['login']);
    expect(recorded.codexHome).toBe(join(stateDir, 'acp-profiles', 'codex', 'work'));
  });

  it('wires acp_install, acp_login, acp_profile_set, and acp_spawn profile in CakeWorkerClient with policy gating and ActivityLog', async () => {
    const { port, wss, hubKeys } = await startMockHub();
    const stateDir = makeTempDir('cake-client-acp-state-');
    const wsDir = makeTempDir('cake-client-acp-ws-');
    const binDir = makeTempDir('cake-client-acp-bin-');
    mkdirSync(wsDir, { recursive: true });

    createFakeNodeCli(
      binDir,
      'claude',
      'fake-claude.mjs',
      [
        "if (process.argv.includes('login')) {",
        "  console.log('Logged in immediately');",
        '  process.exit(0);',
        '}',
      ].join('\n'),
    );
    createFakeNodeCli(
      binDir,
      'pnpm',
      'fake-pnpm.mjs',
      "console.log('installed');",
    );
    process.env.PATH = `${binDir}${delimiter}${dirname(process.execPath)}`;

    const client = new CakeWorkerClient({
      stateDir,
      hubUrl: `http://127.0.0.1:${port}`,
      workerName: 'acp-mgmt-pc',
      kind: 'pc',
      rootPath: wsDir,
      logger: () => {},
    });
    cleanups.push(() => client.stop());

    // Restrict allowedAcpBinaries to exclude 'opencode' and allow 'claude'
    const policy = client.getPolicy();
    policy.allowedAcpBinaries = ['claude'];
    policy.allowShell = false;
    savePolicy(stateDir, policy);
    client.reloadPolicy();

    const responses: WorkerToHubMessage[] = [];
    let hubWs!: WebSocket;

    const authOkPromise = new Promise<void>((resolve) => {
      wss.on('connection', (ws) => {
        hubWs = ws;
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as WorkerToHubMessage;
          responses.push(msg);
          if (msg.type === 'pair_hello') {
            ws.send(
              JSON.stringify({
                type: 'pair_confirmed',
                workerId: 'wrk-acp-1',
                hubPublicKeyPem: hubKeys.publicKeyPem,
                hubFingerprint: hubKeys.fingerprint,
              } satisfies HubToWorkerMessage),
            );
          } else if (msg.type === 'auth_hello') {
            ws.send(
              JSON.stringify({
                type: 'auth_challenge',
                nonce: 'nonce-1',
                hubPublicKeyPem: hubKeys.publicKeyPem,
                hubFingerprint: hubKeys.fingerprint,
              } satisfies HubToWorkerMessage),
            );
          } else if (msg.type === 'auth_response') {
            ws.send(
              JSON.stringify({
                type: 'auth_ok',
                workerId: 'wrk-acp-1',
                pausedAll: false,
              } satisfies HubToWorkerMessage),
            );
            resolve();
          }
        });
      });
    });

    await client.pair({
      hubUrl: `http://127.0.0.1:${port}`,
      code: '123456',
      rootPath: wsDir,
    });
    void client.connect().catch(() => {});
    await authOkPromise;

    const waitForMsg = <T extends WorkerToHubMessage['type']>(
      type: T,
      requestId: string,
    ): Promise<Extract<WorkerToHubMessage, { type: T }>> =>
      new Promise((resolve, reject) => {
        const started = Date.now();
        const timer = setInterval(() => {
          const match = responses.find(
            (m) => m.type === type && 'requestId' in m && m.requestId === requestId,
          ) as Extract<WorkerToHubMessage, { type: T }> | undefined;
          if (match) {
            clearInterval(timer);
            resolve(match);
          } else if (Date.now() - started > 4000) {
            clearInterval(timer);
            reject(new Error(`Timed out waiting for ${type} (${requestId})`));
          }
        }, 20);
      });

    // 1. acp_install blocked when allowShell=false
    hubWs.send(
      JSON.stringify({
        type: 'acp_install',
        requestId: 'req-inst-denied',
        agentId: 'claude',
      } satisfies HubToWorkerMessage),
    );
    const deniedInst = await waitForMsg('acp_install_result', 'req-inst-denied');
    expect(deniedInst.result.ok).toBe(false);
    expect(deniedInst.result.error).toContain('allowShell: false');

    // Enable allowShell and verify opencode is still blocked by allowedAcpBinaries
    policy.allowShell = true;
    savePolicy(stateDir, policy);
    client.reloadPolicy();

    hubWs.send(
      JSON.stringify({
        type: 'acp_install',
        requestId: 'req-inst-disallowed',
        agentId: 'opencode',
      } satisfies HubToWorkerMessage),
    );
    const disallowedInst = await waitForMsg('acp_install_result', 'req-inst-disallowed');
    expect(disallowedInst.result.ok).toBe(false);
    expect(disallowedInst.result.error).toContain('allowedAcpBinaries');

    // 2. acp_install succeeds for allowed agent
    hubWs.send(
      JSON.stringify({
        type: 'acp_install',
        requestId: 'req-inst-ok',
        agentId: 'claude',
      } satisfies HubToWorkerMessage),
    );
    const okInst = await waitForMsg('acp_install_result', 'req-inst-ok');
    expect(okInst.result.ok).toBe(true);

    // 3. acp_profile_set creates and activates isolated profile
    hubWs.send(
      JSON.stringify({
        type: 'acp_profile_set',
        requestId: 'req-prof-1',
        agentId: 'claude',
        profile: 'work',
        create: true,
      } satisfies HubToWorkerMessage),
    );
    const profRes = await waitForMsg('acp_profile_result', 'req-prof-1');
    expect(profRes.ok).toBe(true);
    expect(profRes.acpAgents?.find((a) => a.id === 'claude')?.activeProfile).toBe('work');

    // 4. acp_login runs native login with profile
    hubWs.send(
      JSON.stringify({
        type: 'acp_login',
        requestId: 'req-login-1',
        agentId: 'claude',
        profile: 'work',
      } satisfies HubToWorkerMessage),
    );
    const loginRes = await waitForMsg('acp_login_result', 'req-login-1');
    expect(loginRes.result.ok).toBe(true);
    expect(loginRes.result.status).toBe('authenticated');
    expect(loginRes.result.profile).toBe('work');

    // Verify ActivityLog recorded policy denials and successful ACP actions
    const entries = client.getActivityLog().readRecent(50);
    expect(entries.some((e) => e.kind === 'policy' && e.details.includes('acp_install') && !e.allowed)).toBe(true);
    expect(entries.some((e) => e.kind === 'acp' && e.details === 'acp_install claude' && e.allowed)).toBe(true);
    expect(entries.some((e) => e.kind === 'acp' && e.details.includes('acp_profile_set claude') && e.allowed)).toBe(true);
    expect(entries.some((e) => e.kind === 'acp' && e.details.includes('acp_login claude') && e.allowed)).toBe(true);
  });
});
