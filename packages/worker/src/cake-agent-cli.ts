#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import {
  agent,
  type AgentApp,
  type AgentConnection,
  type AgentContext,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type StopReason,
} from '@agentclientprotocol/sdk';
import type { ThreadEvent } from '@cake/shared';

export interface CakeAgentOptions {
  echo?: boolean;
  hubUrl?: string;
  cookie?: string;
  echoDelayMs?: number;
}

interface AcpSessionState {
  sessionId: string;
  cwd: string;
  threadId?: string;
  activeTurnAbort: AbortController | null;
}

function extractPromptText(
  blocks: ReadonlyArray<{ type: string; text?: string }>,
): string {
  return blocks
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function emitTextChunk(
  client: AgentContext,
  sessionId: string,
  text: string,
): Promise<void> {
  await client.notify(methods.client.session.update, {
    sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
    },
  });
}

async function runEchoTurn(
  client: AgentContext,
  session: AcpSessionState,
  promptText: string,
  signal: AbortSignal,
  echoDelayMs: number,
): Promise<StopReason> {
  const slowMode = promptText.includes('[slow]');
  const chunks = slowMode
    ? Array.from({ length: 20 }, (_, i) => `chunk-${i + 1} `)
    : [`Echo from cake-agent: ${promptText}`];
  const delay = slowMode ? Math.max(echoDelayMs, 25) : echoDelayMs;

  for (const chunk of chunks) {
    if (signal.aborted) {
      return 'cancelled';
    }
    await emitTextChunk(client, session.sessionId, chunk);
    if (delay > 0) {
      const ok = await sleepAbortable(delay, signal);
      if (!ok) {
        return 'cancelled';
      }
    }
  }

  return signal.aborted ? 'cancelled' : 'end_turn';
}

function isThreadEventEnvelope(value: unknown): value is ThreadEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string' &&
    typeof (value as { payload?: unknown }).payload === 'object' &&
    (value as { payload?: unknown }).payload !== null
  );
}

async function runHubTurn(
  client: AgentContext,
  session: AcpSessionState,
  promptText: string,
  hubUrl: string,
  cookie: string,
  signal: AbortSignal,
): Promise<StopReason> {
  const baseUrl = hubUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (cookie) {
    headers.cookie = cookie;
  }

  if (!session.threadId) {
    const createRes = await fetch(`${baseUrl}/api/threads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: promptText.slice(0, 80) || 'ACP session',
        mode: 'build',
      }),
      signal,
    });
    if (!createRes.ok) {
      throw new Error(`Failed to create Hub thread: HTTP ${createRes.status}`);
    }
    const created = (await createRes.json()) as {
      id?: string;
      thread?: { id?: string };
    };
    const resolvedId = created.thread?.id ?? created.id;
    if (!resolvedId) {
      throw new Error('Failed to create Hub thread: missing thread id');
    }
    session.threadId = resolvedId;
  }

  const threadId = session.threadId;

  const abortOnCancel = () => {
    void fetch(`${baseUrl}/api/threads/${encodeURIComponent(threadId)}/stop`, {
      method: 'POST',
      headers,
    }).catch(() => {});
  };
  signal.addEventListener('abort', abortOnCancel, { once: true });

  try {
    const sseController = new AbortController();
    const sseAbort = () => sseController.abort();
    signal.addEventListener('abort', sseAbort, { once: true });

    const sseRes = await fetch(
      `${baseUrl}/api/events?threadId=${encodeURIComponent(threadId)}`,
      {
        headers: {
          ...(cookie ? { cookie } : {}),
          accept: 'text/event-stream',
        },
        signal: sseController.signal,
      },
    );
    if (!sseRes.ok || !sseRes.body) {
      throw new Error(`Failed to open Hub SSE stream: HTTP ${sseRes.status}`);
    }

    const msgRes = await fetch(
      `${baseUrl}/api/threads/${encodeURIComponent(threadId)}/messages`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: promptText }),
        signal,
      },
    );
    if (!msgRes.ok) {
      throw new Error(`Failed to send Hub message: HTTP ${msgRes.status}`);
    }
    const { runId } = (await msgRes.json()) as { runId?: string };

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let eventName = 'message';
    let dataLines: string[] = [];

    const handleBlock = async (): Promise<StopReason | null> => {
      const currentEventName = eventName;
      const lines = dataLines;
      eventName = 'message';
      dataLines = [];

      if (lines.length === 0) {
        return null;
      }
      if (currentEventName !== 'thread_event' && currentEventName !== 'message') {
        return null;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(lines.join('\n')) as unknown;
      } catch {
        return null;
      }

      if (!isThreadEventEnvelope(parsed)) {
        return null;
      }
      const evt = parsed;
      if (evt.threadId && evt.threadId !== threadId) {
        return null;
      }

      if (evt.type === 'assistant_delta') {
        if (!runId || evt.payload.runId === runId) {
          await emitTextChunk(client, session.sessionId, evt.payload.delta);
        }
      } else if (evt.type === 'thought') {
        if (!runId || evt.payload.runId === runId) {
          await client.notify(methods.client.session.update, {
            sessionId: session.sessionId,
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: evt.payload.text },
            },
          });
        }
      } else if (evt.type === 'run_paused') {
        if (!runId || evt.payload.runId === runId) {
          return 'cancelled';
        }
      } else if (evt.type === 'run_completed') {
        if (!runId || evt.payload.runId === runId) {
          return evt.payload.outcome === 'cancelled' || evt.payload.outcome === 'paused'
            ? 'cancelled'
            : 'end_turn';
        }
      } else if (evt.type === 'run_failed') {
        if (!runId || evt.payload.runId === runId) {
          throw new Error(evt.payload.error);
        }
      }
      return null;
    };

    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const rawLine = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

          if (line === '') {
            const stopReason = await handleBlock();
            if (stopReason !== null) {
              return stopReason;
            }
          } else if (!line.startsWith(':')) {
            const colonIdx = line.indexOf(':');
            const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
            let fieldValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
            if (fieldValue.startsWith(' ')) {
              fieldValue = fieldValue.slice(1);
            }
            if (field === 'event') {
              eventName = fieldValue || 'message';
            } else if (field === 'data') {
              dataLines.push(fieldValue);
            }
          }

          newlineIdx = buffer.indexOf('\n');
        }
      }
      if (!signal.aborted && dataLines.length > 0) {
        const stopReason = await handleBlock();
        if (stopReason !== null) {
          return stopReason;
        }
      }
    } catch (err) {
      if (signal.aborted) {
        return 'cancelled';
      }
      throw err;
    } finally {
      signal.removeEventListener('abort', sseAbort);
      sseController.abort();
    }

    return signal.aborted ? 'cancelled' : 'end_turn';
  } catch (err) {
    if (signal.aborted) {
      return 'cancelled';
    }
    throw err;
  } finally {
    signal.removeEventListener('abort', abortOnCancel);
  }
}

/**
 * Creates a configured ACP v1 `AgentApp` for `cake-agent --acp`.
 */
export function createCakeAgentApp(options: CakeAgentOptions = {}): AgentApp {
  const sessions = new Map<string, AcpSessionState>();
  const echoMode = options.echo === true || !options.hubUrl;
  const echoDelayMs = options.echoDelayMs ?? 2;

  const app = agent({ name: 'cake-agent' });

  app.onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: {
      name: 'cake-agent',
      version: '0.1.0',
    },
    agentCapabilities: {
      loadSession: false,
      promptCapabilities: {
        image: false,
        audio: false,
        embeddedContext: false,
      },
    },
  }));

  app.onRequest(methods.agent.session.new, ({ params }) => {
    const sessionId = `cake-acp-${randomUUID()}`;
    sessions.set(sessionId, {
      sessionId,
      cwd: params.cwd,
      activeTurnAbort: null,
    });
    return { sessionId };
  });

  app.onRequest(methods.agent.session.prompt, async ({ params, client, signal }) => {
    const session = sessions.get(params.sessionId);
    if (!session) {
      throw RequestError.invalidParams(undefined, `Unknown ACP sessionId: ${params.sessionId}`);
    }

    const turnAbort = new AbortController();
    session.activeTurnAbort = turnAbort;
    const onConnectionAbort = () => turnAbort.abort();
    signal.addEventListener('abort', onConnectionAbort, { once: true });

    try {
      const promptText = extractPromptText(params.prompt);
      let stopReason: StopReason;

      if (echoMode || !options.hubUrl) {
        stopReason = await runEchoTurn(
          client,
          session,
          promptText,
          turnAbort.signal,
          echoDelayMs,
        );
      } else {
        stopReason = await runHubTurn(
          client,
          session,
          promptText,
          options.hubUrl,
          options.cookie ?? '',
          turnAbort.signal,
        );
      }

      return { stopReason };
    } finally {
      signal.removeEventListener('abort', onConnectionAbort);
      if (session.activeTurnAbort === turnAbort) {
        session.activeTurnAbort = null;
      }
    }
  });

  app.onNotification(methods.agent.session.cancel, ({ params }) => {
    const session = sessions.get(params.sessionId);
    session?.activeTurnAbort?.abort();
  });

  return app;
}

/**
 * Starts the `cake-agent` ACP server over stdio (`process.stdin` / `process.stdout`).
 */
export function startCakeAgentStdio(options: CakeAgentOptions = {}): AgentConnection {
  const app = createCakeAgentApp(options);
  const output = Writable.toWeb(process.stdout) as WritableStream<Uint8Array>;
  const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;
  const stream = ndJsonStream(output, input);
  return app.connect(stream);
}

function parseCliArgs(argv: readonly string[]): CakeAgentOptions {
  const opts: CakeAgentOptions = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--echo') {
      opts.echo = true;
    } else if (arg === '--hub' && argv[i + 1]) {
      opts.hubUrl = argv[i + 1]!;
      i += 1;
    } else if (arg === '--cookie' && argv[i + 1]) {
      opts.cookie = argv[i + 1]!;
      i += 1;
    }
  }
  if (!opts.hubUrl && process.env.CAKE_HUB_URL) {
    opts.hubUrl = process.env.CAKE_HUB_URL;
  }
  if (!opts.cookie && process.env.CAKE_SESSION_COOKIE) {
    opts.cookie = process.env.CAKE_SESSION_COOKIE;
  }
  return opts;
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (isExecutedDirectly()) {
  const opts = parseCliArgs(process.argv.slice(2));
  const conn = startCakeAgentStdio(opts);
  void conn.closed.then(() => {
    process.exit(0);
  });
}
