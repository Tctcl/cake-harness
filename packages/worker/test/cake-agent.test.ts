import { spawn } from 'node:child_process';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = resolve(TEST_DIR, '..');
const AGENT_CLI_TS = join(WORKER_ROOT, 'src', 'cake-agent-cli.ts');
const TSX_LOADER_URL = pathToFileURL(
  join(WORKER_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'),
).href;

describe('cake-agent --acp stdio server', () => {
  it('completes initialize, session/new, streaming session/prompt, and session/cancel over stdio', async () => {
    const child = spawn(
      process.execPath,
      ['--import', TSX_LOADER_URL, AGENT_CLI_TS, '--acp', '--echo'],
      {
        cwd: WORKER_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    try {
      const output = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>;
      const input = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
      const stream = ndJsonStream(output, input);

      const updates: Array<{ sessionId: string; text: string }> = [];

      const acpClient = client({ name: 'cake-test-client' }).onNotification(
        methods.client.session.update,
        ({ params }) => {
          if (
            params.update.sessionUpdate === 'agent_message_chunk' &&
            params.update.content.type === 'text'
          ) {
            updates.push({
              sessionId: params.sessionId,
              text: params.update.content.text,
            });
          }
        },
      );

      await acpClient.connectWith(stream, async (agent) => {
        const initRes = await agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: 'vitest', version: '1.0.0' },
          clientCapabilities: {},
        });
        expect(initRes.protocolVersion).toBe(PROTOCOL_VERSION);
        expect(initRes.agentInfo?.name).toBe('cake-agent');

        const newSession = await agent.request(methods.agent.session.new, {
          cwd: WORKER_ROOT,
          mcpServers: [],
        });
        expect(newSession.sessionId).toMatch(/^cake-acp-/);

        // 1. Streaming prompt turn
        const promptRes = await agent.request(methods.agent.session.prompt, {
          sessionId: newSession.sessionId,
          prompt: [{ type: 'text', text: 'hello ghosthands' }],
        });
        expect(promptRes.stopReason).toBe('end_turn');
        const streamedText = updates
          .filter((u) => u.sessionId === newSession.sessionId)
          .map((u) => u.text)
          .join('');
        expect(streamedText).toContain('Echo from cake-agent: hello ghosthands');

        // 2. Mid-turn session/cancel
        const slowPromptPromise = agent.request(methods.agent.session.prompt, {
          sessionId: newSession.sessionId,
          prompt: [{ type: 'text', text: '[slow] cancel me' }],
        });
        await new Promise((r) => setTimeout(r, 60));
        await agent.notify(methods.agent.session.cancel, {
          sessionId: newSession.sessionId,
        });
        const cancelledRes = await slowPromptPromise;
        expect(cancelledRes.stopReason).toBe('cancelled');
      });
    } finally {
      try {
        child.kill();
      } catch {
        // Ignore if already exited
      }
    }
  });

  it('supports --hub mode against real Hub contract ({ thread: { id } }, /api/events?threadId=..., event: thread_event, /stop)', async () => {
    const requests: Array<{ method: string; url: string; cookie?: string }> = [];
    const openSseResponses = new Set<http.ServerResponse>();
    let msgCount = 0;
    let resolveStop!: () => void;
    const stopPromise = new Promise<void>((resolve) => {
      resolveStop = resolve;
    });

    const server = http.createServer(async (req, res) => {
      const url = req.url ?? '/';
      const method = req.method ?? 'GET';
      requests.push({
        method,
        url,
        ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
      });

      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }

      if (method === 'POST' && url === '/api/threads') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            thread: { id: 'thr_hub_1', title: 'ACP session' },
            events: [],
            approvals: [],
          }),
        );
        return;
      }

      if (method === 'GET' && url === '/api/events?threadId=thr_hub_1') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        openSseResponses.add(res);
        res.on('close', () => openSseResponses.delete(res));

        res.write(`event: ping\ndata: ${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z' })}\n\n`);
        res.write(`event: pause_all\ndata: ${JSON.stringify({ pausedAll: false })}\n\n`);
        res.write(
          `event: runs_updated\ndata: ${JSON.stringify({ runs: [], pausedAll: false })}\n\n`,
        );
        res.write(
          `event: workers_updated\ndata: ${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z' })}\n\n`,
        );
        return;
      }

      if (method === 'POST' && url === '/api/threads/thr_hub_1/messages') {
        msgCount += 1;
        const runId = `run_hub_${msgCount}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, runId }));

        if (msgCount === 1) {
          setTimeout(() => {
            for (const sse of openSseResponses) {
              sse.write(
                `event: thread_event\nid: 1\ndata: ${JSON.stringify({
                  seq: 1,
                  threadId: 'thr_hub_1',
                  timestamp: '2026-01-01T00:00:00.000Z',
                  type: 'thought',
                  payload: { runId, text: 'checking hub' },
                })}\n\n`,
              );
              sse.write(
                `event: thread_event\nid: 2\ndata: ${JSON.stringify({
                  seq: 2,
                  threadId: 'thr_hub_1',
                  timestamp: '2026-01-01T00:00:00.050Z',
                  type: 'assistant_delta',
                  payload: { runId, messageId: 'msg_1', delta: 'Hello from Hub!' },
                })}\n\n`,
              );
              sse.write(
                `event: thread_event\nid: 3\ndata: ${JSON.stringify({
                  seq: 3,
                  threadId: 'thr_hub_1',
                  timestamp: '2026-01-01T00:00:00.100Z',
                  type: 'run_completed',
                  payload: { runId, outcome: 'pass', durationMs: 100, costUsd: 0 },
                })}\n\n`,
              );
            }
          }, 20);
        }
        return;
      }

      if (method === 'POST' && url === '/api/threads/thr_hub_1/stop') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        resolveStop();
        for (const sse of openSseResponses) {
          sse.write(
            `event: thread_event\nid: 4\ndata: ${JSON.stringify({
              seq: 4,
              threadId: 'thr_hub_1',
              timestamp: '2026-01-01T00:00:00.200Z',
              type: 'run_completed',
              payload: { runId: 'run_hub_2', outcome: 'cancelled', durationMs: 50, costUsd: 0 },
            })}\n\n`,
          );
        }
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => resolveListen());
    });

    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP address');
    }
    const hubUrl = `http://127.0.0.1:${addr.port}`;

    const child = spawn(
      process.execPath,
      [
        '--import',
        TSX_LOADER_URL,
        AGENT_CLI_TS,
        '--acp',
        '--hub',
        hubUrl,
        '--cookie',
        'cake_session=sess_123',
      ],
      {
        cwd: WORKER_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    try {
      const output = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>;
      const input = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
      const stream = ndJsonStream(output, input);

      const textChunks: string[] = [];
      const thoughtChunks: string[] = [];

      const acpClient = client({ name: 'cake-hub-test-client' }).onNotification(
        methods.client.session.update,
        ({ params }) => {
          if (
            params.update.sessionUpdate === 'agent_message_chunk' &&
            params.update.content.type === 'text'
          ) {
            textChunks.push(params.update.content.text);
          } else if (
            params.update.sessionUpdate === 'agent_thought_chunk' &&
            params.update.content.type === 'text'
          ) {
            thoughtChunks.push(params.update.content.text);
          }
        },
      );

      await acpClient.connectWith(stream, async (agent) => {
        await agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: 'vitest', version: '1.0.0' },
          clientCapabilities: {},
        });

        const newSession = await agent.request(methods.agent.session.new, {
          cwd: WORKER_ROOT,
          mcpServers: [],
        });

        const turn1 = await agent.request(methods.agent.session.prompt, {
          sessionId: newSession.sessionId,
          prompt: [{ type: 'text', text: 'run on hub' }],
        });
        expect(turn1.stopReason).toBe('end_turn');
        expect(textChunks.join('')).toBe('Hello from Hub!');
        expect(thoughtChunks.join('')).toBe('checking hub');

        const turn2Promise = agent.request(methods.agent.session.prompt, {
          sessionId: newSession.sessionId,
          prompt: [{ type: 'text', text: 'cancel me on hub' }],
        });
        await new Promise((r) => setTimeout(r, 50));
        await agent.notify(methods.agent.session.cancel, {
          sessionId: newSession.sessionId,
        });
        const turn2 = await turn2Promise;
        expect(turn2.stopReason).toBe('cancelled');
      });

      await stopPromise;
      expect(requests.some((r) => r.method === 'POST' && r.url === '/api/threads')).toBe(true);
      expect(
        requests.some((r) => r.method === 'GET' && r.url === '/api/events?threadId=thr_hub_1'),
      ).toBe(true);
      expect(
        requests.some((r) => r.method === 'POST' && r.url === '/api/threads/thr_hub_1/stop'),
      ).toBe(true);
      expect(
        requests.some((r) => r.url.endsWith('/pause')),
      ).toBe(false);
      expect(
        requests.every((r) => r.cookie === 'cake_session=sess_123'),
      ).toBe(true);
    } finally {
      for (const sse of openSseResponses) {
        sse.end();
      }
      try {
        child.kill();
      } catch {
        // Ignore
      }
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
