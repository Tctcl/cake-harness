import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpRunner,
  ActivityLog,
  createDefaultPolicy,
  detectLocalAcpAgents,
  McpBridge,
} from '../src/index.js';

const tempDirs: string[] = [];
const bridgesToClose: McpBridge[] = [];
const runnersToClose: AcpRunner[] = [];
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

afterEach(() => {
  process.env.PATH = originalPath;
  while (bridgesToClose.length > 0) {
    bridgesToClose.pop()?.close();
  }
  while (runnersToClose.length > 0) {
    runnersToClose.pop()?.killAll();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AcpRunner stderr tail capture & Claude ACP detection', () => {
  it('marks vanilla claude CLI unavailable with @zed-industries/claude-agent-acp guidance', () => {
    const binDir = makeTempDir('cake-claude-only-');
    const exeExt = process.platform === 'win32' ? '.exe' : '';
    const claudePath = createFakeExecutable(binDir, `claude${exeExt}`);
    process.env.PATH = binDir;

    const detected = detectLocalAcpAgents();
    const claude = detected.find((a) => a.id === 'claude');
    expect(claude).toBeDefined();
    expect(claude?.available).toBe(false);
    expect(claude?.binaryPath).toBe(claudePath);
    expect(claude?.note).toContain('@zed-industries/claude-agent-acp');

    const stateDir = makeTempDir('cake-claude-state-');
    const workspaceDir = makeTempDir('cake-claude-ws-');
    const policy = createDefaultPolicy(workspaceDir);
    const log = new ActivityLog(stateDir, () => 'w-test');

    const closedReasons: string[] = [];
    const runner = new AcpRunner(
      () => policy,
      log,
      {
        onRpc: () => {},
        onClosed: (_id, reason) => closedReasons.push(reason),
      },
    );
    runnersToClose.push(runner);
    runner.spawnSession('acp_claude_test', 'claude', workspaceDir);
    expect(closedReasons).toHaveLength(1);
    expect(closedReasons[0]).toContain('@zed-industries/claude-agent-acp');
  });

  it('captures the last 2048 bytes of stderr and appends it to onClosed when exit code != 0', async () => {
    const binDir = makeTempDir('cake-acp-stderr-bin-');
    const stateDir = makeTempDir('cake-acp-stderr-state-');
    const workspaceDir = makeTempDir('cake-acp-stderr-ws-');
    mkdirSync(workspaceDir, { recursive: true });

    const scriptPath = join(binDir, 'fake-opencode.mjs');
    writeFileSync(
      scriptPath,
      [
        "const mode = process.env.FAKE_ACP_MODE || 'fail';",
        "if (mode === 'ok') {",
        "  process.stderr.write('ignored diagnostic on clean exit\\n');",
        '  process.exit(0);',
        '}',
        "const padding = 'X'.repeat(3000);",
        "const tailMsg = 'ERR_TAIL: Not logged in (429 rate limit)';",
        'process.stderr.write(padding + "\\n" + tailMsg + "\\n");',
        'process.exit(2);',
      ].join('\n'),
      'utf8',
    );

    if (process.platform === 'win32') {
      createFakeExecutable(
        binDir,
        'opencode.cmd',
        `@"${process.execPath}" "${scriptPath}" %*\r\n`,
      );
      process.env.PATH = `${binDir}${delimiter}${dirname(process.execPath)}`;
    } else {
      createFakeExecutable(
        binDir,
        'opencode',
        `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
      );
      process.env.PATH = `${binDir}${delimiter}${dirname(process.execPath)}`;
    }

    const policy = createDefaultPolicy(workspaceDir);
    const log = new ActivityLog(stateDir, () => 'w-test');

    // Non-zero exit includes trimmed stderr tail capped to last 2048 bytes
    process.env.FAKE_ACP_MODE = 'fail';
    const failReason = await new Promise<string>((resolve) => {
      const runner = new AcpRunner(
        () => policy,
        log,
        {
          onRpc: () => {},
          onClosed: (_id, reason) => resolve(reason),
        },
      );
      runnersToClose.push(runner);
      runner.spawnSession('acp_fail_1', 'opencode', workspaceDir);
    });
    expect(failReason).toContain('exit code 2');
    expect(failReason).toContain('ERR_TAIL: Not logged in (429 rate limit)');
    expect(failReason.length).toBeLessThan(2200);

    // Clean exit (code === 0) does not append stderr tail
    process.env.FAKE_ACP_MODE = 'ok';
    const okReason = await new Promise<string>((resolve) => {
      const runner = new AcpRunner(
        () => policy,
        log,
        {
          onRpc: () => {},
          onClosed: (_id, reason) => resolve(reason),
        },
      );
      runnersToClose.push(runner);
      runner.spawnSession('acp_ok_1', 'opencode', workspaceDir);
    });
    expect(okReason).toBe('ACP exited (exit code 0)');
    delete process.env.FAKE_ACP_MODE;
  });
});

describe('McpBridge persistent stdio session pool & handshake ordering', () => {
  it('awaits initialize before notifications/initialized, persists state across calls, auto-restarts on exit, and closes cleanly', async () => {
    const dir = makeTempDir('cake-stdio-mcp-');
    const stateDir = makeTempDir('cake-stdio-mcp-state-');
    const serverScript = join(dir, 'mock-mcp.mjs');
    writeFileSync(
      serverScript,
      [
        "import fs from 'node:fs';",
        "import readline from 'node:readline';",
        'let stage = 0; // 0 = awaiting initialize, 1 = awaiting notifications/initialized, 2 = ready',
        'let callCount = 0;',
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'rl.on("line", (line) => {',
        '  const trimmed = line.trim();',
        '  if (!trimmed) return;',
        '  const msg = JSON.parse(trimmed);',
        '  if (msg.method === "initialize") {',
        '    if (stage !== 0) {',
        '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "unexpected initialize" } }) + "\\n");',
        '      return;',
        '    }',
        '    stage = 1;',
        '    setTimeout(() => {',
        '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }) + "\\n");',
        '    }, 25);',
        '    return;',
        '  }',
        '  if (msg.method === "notifications/initialized") {',
        '    if (stage !== 1) {',
        '      process.exit(9);',
        '    }',
        '    stage = 2;',
        '    return;',
        '  }',
        '  if (stage !== 2) {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: `Handshake incomplete (stage=${stage}) before ${msg.method}` } }) + "\\n");',
        '    return;',
        '  }',
        '  if (msg.method === "tools/list") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping_counter", description: "Counts calls" }, { name: "crash_once", description: "Exits on first attempt" }] } }) + "\\n");',
        '    return;',
        '  }',
        '  if (msg.method === "tools/call") {',
        '    if (msg.params?.name === "crash_once") {',
        '      const marker = process.env.CRASH_MARKER;',
        '      if (marker && !fs.existsSync(marker)) {',
        '        fs.writeFileSync(marker, "1");',
        '        process.exit(1);',
        '      }',
        '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: { pid: process.pid, recovered: true } } }) + "\\n");',
        '      return;',
        '    }',
        '    callCount += 1;',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: { pid: process.pid, callCount, echo: msg.params?.arguments ?? {} } } }) + "\\n");',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );

    const markerPath = join(dir, 'crashed.flag');
    process.env.CRASH_MARKER = markerPath;
    const policy = createDefaultPolicy(dir);
    policy.allowLocalMcpBridge = true;
    policy.mcpServers = [
      {
        id: 'mock-stdio',
        name: 'Mock Stdio MCP',
        transport: 'stdio',
        endpoint: 'stdio://mock-mcp',
        command: process.execPath,
        args: [serverScript],
      },
    ];

    const log = new ActivityLog(stateDir, () => 'w-test');
    const bridge = new McpBridge(() => policy, log);
    bridgesToClose.push(bridge);

    const listRes = await bridge.listTools('mock-stdio');
    expect(listRes.ok).toBe(true);
    expect(listRes.tools?.map((t) => t.name)).toEqual(['ping_counter', 'crash_once']);

    const call1 = await bridge.callTool('mock-stdio', 'ping_counter', { n: 1 });
    expect(call1.ok).toBe(true);
    const out1 = call1.output as { pid: number; callCount: number };
    expect(out1.callCount).toBe(1);

    const call2 = await bridge.callTool('mock-stdio', 'ping_counter', { n: 2 });
    expect(call2.ok).toBe(true);
    const out2 = call2.output as { pid: number; callCount: number };
    expect(out2.pid).toBe(out1.pid);
    expect(out2.callCount).toBe(2);

    // Crash the pooled child and verify auto-restart once on the call + fresh PID
    const crashRes = await bridge.callTool('mock-stdio', 'crash_once', {});
    expect(crashRes.ok).toBe(true);
    const out3 = crashRes.output as { pid: number; recovered: boolean };
    expect(out3.pid).not.toBe(out1.pid);
    expect(out3.recovered).toBe(true);

    delete process.env.CRASH_MARKER;
    bridge.shutdown();
  });
});
