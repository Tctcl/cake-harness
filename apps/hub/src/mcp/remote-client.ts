export interface RemoteMcpToolDefinition {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema?: Record<string, unknown> | undefined;
}

export interface RemoteMcpCallResult {
  readonly output: string;
  readonly isError: boolean;
}

interface JsonRpcEnvelope {
  readonly jsonrpc?: string;
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: {
    readonly code?: number;
    readonly message?: string;
    readonly data?: unknown;
  };
}

const REMOTE_MCP_TIMEOUT_MS = 10_000;

/**
 * Validates that a remote MCP server URL uses `http://` or `https://`.
 */
export function validateRemoteMcpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid MCP server URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('MCP server URL must use http:// or https://');
  }
  return parsed;
}

function parseSseJsonRpc(body: string, expectedId: number): JsonRpcEnvelope | undefined {
  let lastParsed: JsonRpcEnvelope | undefined;
  const blocks = body.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) {
      continue;
    }
    const payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') {
      continue;
    }
    try {
      const parsed = JSON.parse(payload) as JsonRpcEnvelope;
      lastParsed = parsed;
      if (parsed.id === expectedId) {
        return parsed;
      }
    } catch {
      // Ignore non-JSON SSE data frames.
    }
  }
  return lastParsed;
}

async function parseMcpResponse(
  response: Response,
  expectedId: number,
): Promise<JsonRpcEnvelope> {
  const raw = await response.text();
  if (!response.ok) {
    const preview = raw.trim().slice(0, 300);
    throw new Error(
      preview
        ? `HTTP ${response.status} ${response.statusText || 'Error'}: ${preview}`
        : `HTTP ${response.status} ${response.statusText || 'Error'}`,
    );
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('text/event-stream')) {
    const sseParsed = parseSseJsonRpc(raw, expectedId);
    if (!sseParsed) {
      throw new Error('Remote MCP SSE response did not contain a valid JSON-RPC payload.');
    }
    return sseParsed;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const sseFallback = parseSseJsonRpc(raw, expectedId);
    if (sseFallback) {
      return sseFallback;
    }
    throw new Error('Remote MCP server returned invalid JSON.');
  }

  if (Array.isArray(parsed)) {
    const match = (parsed as JsonRpcEnvelope[]).find((item) => item?.id === expectedId);
    if (match) {
      return match;
    }
    const first = parsed[0] as JsonRpcEnvelope | undefined;
    if (first) {
      return first;
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Remote MCP server returned an invalid JSON-RPC envelope.');
  }
  return parsed as JsonRpcEnvelope;
}

async function postJsonRpc(
  url: string,
  body: Record<string, unknown>,
  options: {
    readonly authToken?: string | undefined;
    readonly sessionId?: string | undefined;
    readonly fetchFn: typeof fetch;
    readonly signal: AbortSignal;
    readonly expectResponse?: boolean | undefined;
  },
): Promise<{ readonly envelope: JsonRpcEnvelope | undefined; readonly sessionId: string | undefined }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (options.authToken) {
    headers['Authorization'] = `Bearer ${options.authToken}`;
  }
  if (options.sessionId) {
    headers['Mcp-Session-Id'] = options.sessionId;
  }

  const response = await options.fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });

  const nextSessionId = response.headers.get('mcp-session-id') ?? options.sessionId;
  if (options.expectResponse === false) {
    return { envelope: undefined, sessionId: nextSessionId };
  }

  const expectedId = typeof body.id === 'number' ? body.id : 1;
  const envelope = await parseMcpResponse(response, expectedId);
  if (envelope.error) {
    throw new Error(
      envelope.error.message
        ? `MCP error ${envelope.error.code ?? -32000}: ${envelope.error.message}`
        : `MCP error ${envelope.error.code ?? -32000}`,
    );
  }
  return { envelope, sessionId: nextSessionId };
}

async function initializeMcpSession(input: {
  readonly url: string;
  readonly authToken?: string | undefined;
  readonly fetchFn: typeof fetch;
  readonly signal: AbortSignal;
}): Promise<string | undefined> {
  const initRes = await postJsonRpc(
    input.url,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'cake-hub', version: '0.1.0' },
      },
    },
    {
      authToken: input.authToken,
      fetchFn: input.fetchFn,
      signal: input.signal,
    },
  );

  // Best-effort MCP initialized notification (ignore non-fatal server responses).
  await postJsonRpc(
    input.url,
    {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    },
    {
      authToken: input.authToken,
      sessionId: initRes.sessionId,
      fetchFn: input.fetchFn,
      signal: input.signal,
      expectResponse: false,
    },
  ).catch(() => undefined);

  return initRes.sessionId;
}

function withTimeoutSignal(parentSignal?: AbortSignal): {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Remote MCP request timed out after ${REMOTE_MCP_TIMEOUT_MS}ms.`));
  }, REMOTE_MCP_TIMEOUT_MS);
  timer.unref();

  const onParentAbort = (): void => {
    controller.abort(parentSignal?.reason);
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

/**
 * Connects to a remote HTTP MCP server (`initialize` + `tools/list`) and returns its tool list.
 */
export async function listRemoteMcpTools(input: {
  readonly url: string;
  readonly authToken?: string | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<RemoteMcpToolDefinition[]> {
  const cleanUrl = validateRemoteMcpUrl(input.url).toString();
  const fetchFn = input.fetchFn ?? fetch;
  const { signal, cleanup } = withTimeoutSignal(input.signal);

  try {
    const sessionId = await initializeMcpSession({
      url: cleanUrl,
      authToken: input.authToken,
      fetchFn,
      signal,
    });

    const listRes = await postJsonRpc(
      cleanUrl,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      },
      {
        authToken: input.authToken,
        sessionId,
        fetchFn,
        signal,
      },
    );

    const resultObj =
      listRes.envelope?.result && typeof listRes.envelope.result === 'object'
        ? (listRes.envelope.result as { tools?: unknown })
        : undefined;
    const rawTools = Array.isArray(resultObj?.tools) ? resultObj.tools : [];

    const tools: RemoteMcpToolDefinition[] = [];
    for (const item of rawTools) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      if (!name) {
        continue;
      }
      const description = typeof rec.description === 'string' ? rec.description : undefined;
      const inputSchema =
        rec.inputSchema && typeof rec.inputSchema === 'object' && !Array.isArray(rec.inputSchema)
          ? (rec.inputSchema as Record<string, unknown>)
          : undefined;
      tools.push({
        name,
        ...(description !== undefined ? { description } : {}),
        ...(inputSchema !== undefined ? { inputSchema } : {}),
      });
    }
    return tools;
  } finally {
    cleanup();
  }
}

/**
 * Invokes a tool on a remote HTTP MCP server (`initialize` + `tools/call`).
 */
export async function callRemoteMcpTool(input: {
  readonly url: string;
  readonly authToken?: string | undefined;
  readonly toolName: string;
  readonly args?: Record<string, unknown> | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<RemoteMcpCallResult> {
  const cleanUrl = validateRemoteMcpUrl(input.url).toString();
  const fetchFn = input.fetchFn ?? fetch;
  const { signal, cleanup } = withTimeoutSignal(input.signal);

  try {
    const sessionId = await initializeMcpSession({
      url: cleanUrl,
      authToken: input.authToken,
      fetchFn,
      signal,
    });

    const callRes = await postJsonRpc(
      cleanUrl,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: input.toolName,
          arguments: input.args ?? {},
        },
      },
      {
        authToken: input.authToken,
        sessionId,
        fetchFn,
        signal,
      },
    );

    const result = callRes.envelope?.result;
    if (result && typeof result === 'object') {
      const rec = result as {
        content?: unknown;
        isError?: unknown;
      };
      const isError = rec.isError === true;
      if (Array.isArray(rec.content)) {
        const parts: string[] = [];
        for (const block of rec.content) {
          if (block && typeof block === 'object') {
            const b = block as Record<string, unknown>;
            if (b.type === 'text' && typeof b.text === 'string') {
              parts.push(b.text);
            } else {
              parts.push(JSON.stringify(b));
            }
          }
        }
        return {
          output: parts.join('\n') || JSON.stringify(result),
          isError,
        };
      }
      return {
        output: JSON.stringify(result),
        isError,
      };
    }

    return {
      output: typeof result === 'string' ? result : JSON.stringify(result ?? null),
      isError: false,
    };
  } finally {
    cleanup();
  }
}
