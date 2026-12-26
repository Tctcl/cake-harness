import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import type { BridgedMcpServerSummary, BridgedMcpTool } from '@cake/shared';
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import {
  isLocalhostMcpEndpoint,
  type WorkerMcpServerConfig,
  type WorkerPolicyFile,
} from './policy.js';

export interface InProcessMcpAdapter {
  listTools: () => Promise<Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>>;
  callTool: (
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<{ content?: unknown; isError?: boolean }>;
}

export interface McpListToolsResponse {
  ok: boolean;
  tools?: BridgedMcpTool[];
  error?: string;
}

export interface McpCallToolResponse {
  ok: boolean;
  output?: unknown;
  isError?: boolean;
  error?: string;
}

/**
 * Validates that an HTTP MCP server endpoint strictly binds to loopback
 * (`127.0.0.1`, `localhost`, or `[::1]`).
 */
export function validateLocalMcpEndpoint(
  endpoint: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  if (!isLocalhostMcpEndpoint(endpoint)) {
    return {
      ok: false,
      reason: `MCP HTTP endpoint '${endpoint}' rejected: only localhost/127.0.0.1/[::1] is permitted`,
    };
  }
  return { ok: true, url: new URL(endpoint) };
}

const STDIO_RPC_TIMEOUT_MS = 15_000;
const STDIO_STDERR_TAIL_CHARS = 1024;

interface PendingStdioRpc {
  readonly method: string;
  readonly resolve: (result: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
}

interface StdioMcpSession {
  readonly serverId: string;
  readonly command: string;
  readonly argsKey: string;
  readonly child: ChildProcessWithoutNullStreams;
  readonly pending: Map<number, PendingStdioRpc>;
  readyPromise: Promise<void>;
  closed: boolean;
  stdoutBuf: string;
  stderrTail: string;
}

class StdioSessionClosedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StdioSessionClosedError';
  }
}

/**
 * Bridges local MCP servers (e.g., Ghosthands MCP on `127.0.0.1`) over worker-local
 * JSON-RPC 2.0, strictly gated by `policy.allowLocalMcpBridge` (default `false`).
 */
export class McpBridge {
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly activityLog: ActivityLog;
  private readonly onActivity: ((entry: WorkerLocalActivityEntry) => void) | undefined;
  private readonly inProcessAdapters = new Map<string, InProcessMcpAdapter>();
  readonly #stdioSessions = new Map<string, StdioMcpSession>();
  private nextRpcId = 1;

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    onActivity?: (entry: WorkerLocalActivityEntry) => void,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.onActivity = onActivity;
  }

  close(): void {
    for (const session of [...this.#stdioSessions.values()]) {
      this.terminateStdioSession(session, `Stdio MCP session '${session.serverId}' closed`);
    }
    this.#stdioSessions.clear();
  }

  shutdown(): void {
    this.close();
  }

  registerInProcessAdapter(serverId: string, adapter: InProcessMcpAdapter): void {
    this.inProcessAdapters.set(serverId, adapter);
  }

  unregisterInProcessAdapter(serverId: string): void {
    this.inProcessAdapters.delete(serverId);
  }

  async probeServers(): Promise<BridgedMcpServerSummary[]> {
    const policy = this.getPolicy();
    const summaries: BridgedMcpServerSummary[] = [];

    for (const server of policy.mcpServers) {
      let online = false;
      let toolCount = 0;

      if (policy.allowLocalMcpBridge) {
        try {
          const tools = await this.fetchToolsFromServer(server);
          online = true;
          toolCount = tools.length;
        } catch {
          online = false;
        }
      }

      summaries.push({
        id: server.id,
        name: server.name,
        transport: server.transport,
        endpoint: server.endpoint,
        online,
        toolCount,
      });
    }

    return summaries;
  }

  async listTools(serverId?: string): Promise<McpListToolsResponse> {
    const start = Date.now();
    const policy = this.getPolicy();
    if (!policy.allowLocalMcpBridge) {
      const error =
        'Local MCP bridge is disabled by worker policy (allowLocalMcpBridge: false)';
      this.recordActivity('policy', `mcp_list_tools${serverId ? ` ${serverId}` : ''}`, error, 0, false);
      return { ok: false, error };
    }

    const targets = serverId
      ? policy.mcpServers.filter((s) => s.id === serverId)
      : policy.mcpServers;

    if (serverId && targets.length === 0) {
      return { ok: false, error: `MCP server '${serverId}' is not configured in worker policy` };
    }

    const tools: BridgedMcpTool[] = [];
    for (const server of targets) {
      try {
        const serverTools = await this.fetchToolsFromServer(server);
        tools.push(...serverTools);
      } catch (err) {
        if (serverId) {
          const message = err instanceof Error ? err.message : String(err);
          this.recordActivity('mcp', `tools/list ${serverId}`, message, Date.now() - start, false);
          return { ok: false, error: message };
        }
      }
    }

    this.recordActivity(
      'mcp',
      `tools/list${serverId ? ` ${serverId}` : ''}`,
      `${tools.length} tool(s)`,
      Date.now() - start,
      true,
    );
    return { ok: true, tools };
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    opId?: string,
  ): Promise<McpCallToolResponse> {
    const start = Date.now();
    const policy = this.getPolicy();
    if (!policy.allowLocalMcpBridge) {
      const error =
        'Local MCP bridge is disabled by worker policy (allowLocalMcpBridge: false)';
      this.recordActivity('policy', `mcp_call ${serverId}.${toolName}`, error, 0, false, opId);
      return { ok: false, error };
    }

    const server = policy.mcpServers.find((s) => s.id === serverId);
    if (!server) {
      const error = `MCP server '${serverId}' is not configured in worker policy`;
      this.recordActivity('policy', `mcp_call ${serverId}.${toolName}`, error, 0, false, opId);
      return { ok: false, error };
    }

    try {
      const adapter = this.inProcessAdapters.get(server.id);
      let result: { content?: unknown; isError?: boolean };
      if (adapter) {
        result = await adapter.callTool(toolName, args);
      } else {
        result = (await this.rpcCall(server, 'tools/call', {
          name: toolName,
          arguments: args,
        })) as { content?: unknown; isError?: boolean };
      }

      const durationMs = Date.now() - start;
      const isError = result.isError === true;
      this.recordActivity(
        'mcp',
        `${server.id}.${toolName}`,
        isError ? 'tool error' : 'ok',
        durationMs,
        !isError,
        opId,
      );
      return {
        ok: true,
        output: result.content ?? result,
        isError,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.recordActivity('mcp', `${server.id}.${toolName}`, error, Date.now() - start, false, opId);
      return { ok: false, error };
    }
  }

  private async fetchToolsFromServer(server: WorkerMcpServerConfig): Promise<BridgedMcpTool[]> {
    const adapter = this.inProcessAdapters.get(server.id);
    if (adapter) {
      const list = await adapter.listTools();
      return list.map((t) => toBridgedTool(server, t));
    }

    const result = (await this.rpcCall(server, 'tools/list', {})) as {
      tools?: Array<{
        name: string;
        description?: string;
        inputSchema?: Record<string, unknown>;
      }>;
    };
    const list = Array.isArray(result.tools) ? result.tools : [];
    return list.map((t) => toBridgedTool(server, t));
  }

  private async rpcCall(
    server: WorkerMcpServerConfig,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (server.transport === 'http') {
      const valid = validateLocalMcpEndpoint(server.endpoint);
      if (!valid.ok) {
        throw new Error(valid.reason);
      }
      return this.httpJsonRpc(valid.url.toString(), method, params);
    }

    if (!server.command) {
      throw new Error(`Stdio MCP server '${server.id}' has no command configured`);
    }
    return this.stdioJsonRpc(server, method, params);
  }

  private async httpJsonRpc(
    endpoint: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const id = this.nextRpcId++;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status} from ${endpoint}`);
    }

    const contentType = res.headers.get('content-type') ?? '';
    const rawText = await res.text();
    let payload: { result?: unknown; error?: { message?: string } };

    if (contentType.includes('text/event-stream')) {
      const dataLines = rawText
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      const last = dataLines[dataLines.length - 1];
      if (!last) {
        throw new Error('Empty SSE response from MCP server');
      }
      payload = JSON.parse(last) as { result?: unknown; error?: { message?: string } };
    } else {
      payload = JSON.parse(rawText) as { result?: unknown; error?: { message?: string } };
    }

    if (payload.error) {
      throw new Error(payload.error.message ?? 'MCP JSON-RPC error');
    }
    return payload.result ?? {};
  }

  private async stdioJsonRpc(
    server: WorkerMcpServerConfig,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const first = this.getOrStartStdioSession(server);
    try {
      await first.session.readyPromise;
      return await this.sendStdioRequest(first.session, method, params);
    } catch (err) {
      if (first.reused && (first.session.closed || err instanceof StdioSessionClosedError)) {
        this.terminateStdioSession(
          first.session,
          `Stdio MCP session '${server.id}' restarted`,
        );
        const retry = this.getOrStartStdioSession(server);
        await retry.session.readyPromise;
        return await this.sendStdioRequest(retry.session, method, params);
      }
      if (first.session.closed) {
        this.terminateStdioSession(
          first.session,
          `Stdio MCP session '${server.id}' failed`,
        );
      }
      throw err;
    }
  }

  private getOrStartStdioSession(server: WorkerMcpServerConfig): {
    session: StdioMcpSession;
    reused: boolean;
  } {
    const command = server.command!;
    const args = server.args ?? [];
    const argsKey = JSON.stringify(args);

    const existing = this.#stdioSessions.get(server.id);
    if (
      existing &&
      !existing.closed &&
      existing.child.exitCode === null &&
      !existing.child.killed &&
      existing.command === command &&
      existing.argsKey === argsKey
    ) {
      return { session: existing, reused: true };
    }

    if (existing) {
      this.terminateStdioSession(
        existing,
        `Stdio MCP session '${server.id}' replaced`,
      );
    }

    const child = spawn(command, [...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const session: StdioMcpSession = {
      serverId: server.id,
      command,
      argsKey,
      child,
      pending: new Map(),
      readyPromise: Promise.resolve(),
      closed: false,
      stdoutBuf: '',
      stderrTail: '',
    };
    this.#stdioSessions.set(server.id, session);

    child.stdout.on('data', (chunk: Buffer) => {
      if (session.closed) {
        return;
      }
      session.stdoutBuf += chunk.toString('utf8');
      const lines = session.stdoutBuf.split(/\r?\n/);
      session.stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed) as {
            id?: unknown;
            result?: unknown;
            error?: { message?: string };
          };
          if (typeof msg.id === 'number') {
            const pending = session.pending.get(msg.id);
            if (!pending) {
              continue;
            }
            clearTimeout(pending.timer);
            session.pending.delete(msg.id);
            if (msg.error) {
              pending.reject(new Error(msg.error.message ?? 'Stdio MCP error'));
            } else {
              pending.resolve(msg.result ?? {});
            }
          }
        } catch {
          // Ignore non-JSON diagnostic lines
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (session.closed) {
        return;
      }
      session.stderrTail += chunk.toString('utf8');
      if (session.stderrTail.length > STDIO_STDERR_TAIL_CHARS) {
        session.stderrTail = session.stderrTail.slice(-STDIO_STDERR_TAIL_CHARS);
      }
    });

    child.once('error', (err) => {
      const stderr = session.stderrTail.trim();
      const suffix = stderr ? `: ${stderr}` : '';
      this.terminateStdioSession(
        session,
        `Stdio MCP process error (${err.message})${suffix}`,
      );
    });

    child.once('exit', (code, signal) => {
      const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
      const stderr = session.stderrTail.trim();
      const suffix = stderr ? `: ${stderr}` : '';
      this.terminateStdioSession(
        session,
        `Stdio MCP process exited (${reason}) before replying${suffix}`,
      );
    });

    session.readyPromise = (async () => {
      await this.sendStdioRequest(session, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'cake-worker', version: '0.1.0' },
      });
      if (session.closed || session.child.stdin.destroyed || !session.child.stdin.writable) {
        throw new StdioSessionClosedError(
          `Stdio MCP server '${server.id}' closed during initialization`,
        );
      }
      session.child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
      );
    })();
    session.readyPromise.catch(() => undefined);

    return { session, reused: false };
  }

  private sendStdioRequest(
    session: StdioMcpSession,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (session.closed || session.child.stdin.destroyed || !session.child.stdin.writable) {
      return Promise.reject(
        new StdioSessionClosedError(`Stdio MCP session '${session.serverId}' is closed`),
      );
    }

    const id = this.nextRpcId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        rejectPromise(new Error(`Stdio MCP call '${method}' timed out`));
      }, STDIO_RPC_TIMEOUT_MS);
      timer.unref();

      session.pending.set(id, {
        method,
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
      });

      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      try {
        session.child.stdin.write(`${payload}\n`);
      } catch (err) {
        clearTimeout(timer);
        session.pending.delete(id);
        rejectPromise(
          new StdioSessionClosedError(
            err instanceof Error ? err.message : 'Failed to write to stdio MCP stdin',
          ),
        );
      }
    });
  }

  private terminateStdioSession(session: StdioMcpSession, reason: string): void {
    if (this.#stdioSessions.get(session.serverId) === session) {
      this.#stdioSessions.delete(session.serverId);
    }
    if (session.closed) {
      return;
    }
    session.closed = true;

    for (const [id, pending] of session.pending.entries()) {
      clearTimeout(pending.timer);
      session.pending.delete(id);
      pending.reject(new StdioSessionClosedError(reason));
    }

    try {
      session.child.stdin.end();
    } catch {
      // Ignore
    }
    try {
      session.child.kill();
    } catch {
      // Ignore
    }
  }

  private recordActivity(
    kind: 'mcp' | 'policy',
    details: string,
    result: string,
    durationMs: number,
    allowed: boolean,
    opId?: string,
  ): void {
    const input: Parameters<ActivityLog['append']>[0] = {
      agent: 'mcp-bridge',
      kind,
      details,
      result,
      durationMs,
      allowed,
    };
    if (opId !== undefined) {
      input.opId = opId;
    }
    const entry = this.activityLog.append(input);
    this.onActivity?.(entry);
  }
}

function toBridgedTool(
  server: WorkerMcpServerConfig,
  raw: { name: string; description?: string; inputSchema?: Record<string, unknown> },
): BridgedMcpTool {
  const tool: BridgedMcpTool = {
    serverId: server.id,
    serverName: server.name,
    name: raw.name,
    description: raw.description ?? '',
  };
  if (raw.inputSchema !== undefined) {
    tool.inputSchema = raw.inputSchema;
  }
  return tool;
}
