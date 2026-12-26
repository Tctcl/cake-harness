import { useEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactKind } from '@cake/shared';

const STRICT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

export interface SandboxedFrameProps {
  title: string;
  kind: ArtifactKind;
  content: string;
  mimeType?: string | undefined;
  mcpAppUri?: string | null | undefined;
  variant?: 'preview' | 'panel' | undefined;
  onStatusMessage?: ((text: string) => void) | undefined;
  onAppMessage?: ((text: string) => void) | undefined;
}

interface ResolvedThemeTokens {
  colorScheme: 'light' | 'dark';
  bg: string;
  surfaceLow: string;
  surfaceHigh: string;
  line: string;
  ink: string;
  inkMuted: string;
  fontUi: string;
  fontCode: string;
}

function readThemeTokens(): ResolvedThemeTokens {
  if (typeof window === 'undefined') {
    return {
      colorScheme: 'light',
      bg: 'Canvas',
      surfaceLow: 'Canvas',
      surfaceHigh: 'Canvas',
      line: 'GrayText',
      ink: 'CanvasText',
      inkMuted: 'GrayText',
      fontUi: 'system-ui, sans-serif',
      fontCode: 'ui-monospace, monospace',
    };
  }
  const root = document.documentElement;
  const styles = window.getComputedStyle(root);
  const explicit = root.getAttribute('data-theme');
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  const colorScheme: 'light' | 'dark' =
    explicit === 'dark' || (explicit !== 'light' && prefersDark) ? 'dark' : 'light';

  const pick = (name: string, fallback: string): string => {
    const val = styles.getPropertyValue(name).trim();
    return val || fallback;
  };

  return {
    colorScheme,
    bg: pick('--cake-bg', 'Canvas'),
    surfaceLow: pick('--cake-surface-low', 'Canvas'),
    surfaceHigh: pick('--cake-surface-high', 'Canvas'),
    line: pick('--cake-line', 'GrayText'),
    ink: pick('--cake-ink', 'CanvasText'),
    inkMuted: pick('--cake-ink-muted', 'GrayText'),
    fontUi: pick('--cake-font-ui', 'system-ui, sans-serif'),
    fontCode: pick('--cake-font-code', 'ui-monospace, monospace'),
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(escaped: string): string {
  return escaped
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<span class="md-link">$1</span>');
}

function markdownToSafeHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let inList = false;

  const closeList = (): void => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      closeList();
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        inCode = false;
        codeLines = [];
      } else {
        inCode = true;
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      closeList();
      const level = headingMatch[1]?.length ?? 1;
      out.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2] ?? ''))}</h${level}>`);
      continue;
    }

    const listMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (listMatch) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(listMatch[1] ?? ''))}</li>`);
      continue;
    }

    closeList();
    if (trimmed.startsWith('> ')) {
      out.push(`<blockquote>${renderInlineMarkdown(escapeHtml(trimmed.slice(2)))}</blockquote>`);
      continue;
    }

    out.push(`<p>${renderInlineMarkdown(escapeHtml(trimmed))}</p>`);
  }

  if (inCode) {
    out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  closeList();
  return out.join('\n');
}

/**
 * Lightweight zero-CDN Mermaid flowchart renderer with graceful source fallback
 * so Mermaid artifacts render cleanly under `default-src 'none'`.
 */
function mermaidToSafeHtml(source: string): string {
  const lines = source
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('%%'));

  const header = lines[0] ?? '';
  const isFlow = /^(flowchart|graph)\s+(TD|TB|LR|RL)/i.test(header);
  if (!isFlow) {
    return `<pre><code>${escapeHtml(source)}</code></pre>`;
  }

  const horizontal = /LR|RL/i.test(header);
  const nodes = new Map<string, string>();
  const edges: Array<{ from: string; to: string; label: string }> = [];

  const parseNodeToken = (raw: string): { id: string; label: string } | null => {
    const cleaned = raw.trim();
    const m = /^([A-Za-z0-9_-]+)(?:\[(.*?)\]|\((.*?)\)|\{(.*?)\})?$/.exec(cleaned);
    if (!m || !m[1]) {
      return null;
    }
    const id = m[1];
    const label = m[2] ?? m[3] ?? m[4] ?? id;
    if (!nodes.has(id)) {
      nodes.set(id, label);
    }
    return { id, label };
  };

  for (const line of lines.slice(1)) {
    const edgeMatch = /^(.+?)\s*--+(?:\|([^|]+)\|)?\s*>+\s*(.+)$/.exec(line);
    if (edgeMatch && edgeMatch[1] && edgeMatch[3]) {
      const left = parseNodeToken(edgeMatch[1]);
      const right = parseNodeToken(edgeMatch[3]);
      if (left && right) {
        edges.push({ from: left.id, to: right.id, label: (edgeMatch[2] ?? '').trim() });
      }
      continue;
    }
    parseNodeToken(line);
  }

  const nodeIds = [...nodes.keys()];
  if (nodeIds.length === 0) {
    return `<pre><code>${escapeHtml(source)}</code></pre>`;
  }

  const boxW = 160;
  const boxH = 44;
  const gap = 46;
  const pad = 20;
  const coords = new Map<string, { x: number; y: number }>();

  nodeIds.forEach((id, idx) => {
    coords.set(id, {
      x: horizontal ? pad + idx * (boxW + gap) : pad,
      y: horizontal ? pad : pad + idx * (boxH + gap),
    });
  });

  const width = horizontal ? pad * 2 + nodeIds.length * boxW + Math.max(0, nodeIds.length - 1) * gap : pad * 2 + boxW;
  const height = horizontal ? pad * 2 + boxH : pad * 2 + nodeIds.length * boxH + Math.max(0, nodeIds.length - 1) * gap;

  const svgParts: string[] = [
    `<svg viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;height:auto;display:block;margin:0 auto">`,
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor"/></marker></defs>',
  ];

  for (const edge of edges) {
    const a = coords.get(edge.from);
    const b = coords.get(edge.to);
    if (!a || !b) continue;
    const x1 = horizontal ? a.x + boxW : a.x + boxW / 2;
    const y1 = horizontal ? a.y + boxH / 2 : a.y + boxH;
    const x2 = horizontal ? b.x : b.x + boxW / 2;
    const y2 = horizontal ? b.y + boxH / 2 : b.y;
    svgParts.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="currentColor" stroke-width="1.5" marker-end="url(#arrow)" opacity="0.65"/>`,
    );
    if (edge.label) {
      svgParts.push(
        `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 4}" text-anchor="middle" font-size="11" fill="currentColor">${escapeHtml(edge.label)}</text>`,
      );
    }
  }

  for (const id of nodeIds) {
    const pos = coords.get(id);
    const label = nodes.get(id) ?? id;
    if (!pos) continue;
    svgParts.push(
      `<rect x="${pos.x}" y="${pos.y}" width="${boxW}" height="${boxH}" rx="10" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.8"/>`,
    );
    svgParts.push(
      `<text x="${pos.x + boxW / 2}" y="${pos.y + boxH / 2 + 5}" text-anchor="middle" font-size="13" fill="currentColor">${escapeHtml(label)}</text>`,
    );
  }

  svgParts.push('</svg>');
  return svgParts.join('');
}

function buildResizeBridgeScript(): string {
  return `<script>
(function(){
  function reportHeight(){
    try {
      var h = Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
      if (h > 0 && window.parent && window.parent !== window) {
        window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/size-changed', params: { height: h } }, '*');
      }
    } catch (_) {}
  }
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(reportHeight);
    ro.observe(document.documentElement);
  }
  window.addEventListener('load', reportHeight);
  setTimeout(reportHeight, 60);
})();
</script>`;
}

function injectCspIntoHtmlDocument(rawHtml: string, includeResizeBridge: boolean): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${STRICT_CSP}">`;
  const bridge = includeResizeBridge ? buildResizeBridgeScript() : '';

  let html = rawHtml;
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (match) => `${match}\n${cspMeta}`);
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(/<html[^>]*>/i, (match) => `${match}\n<head>${cspMeta}</head>`);
  } else {
    html = `<!doctype html><html><head><meta charset="utf-8">${cspMeta}</head><body>${html}</body></html>`;
  }

  if (bridge) {
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${bridge}\n</body>`);
    } else {
      html = `${html}\n${bridge}`;
    }
  }
  return html;
}

function buildSrcDoc(
  kind: ArtifactKind,
  content: string,
  mimeType: string | undefined,
  tokens: ResolvedThemeTokens,
  variant: 'preview' | 'panel',
): string {
  const isMcpApp =
    kind === 'mcp-app' || Boolean(mimeType && mimeType.includes('profile=mcp-app'));
  const includeResizeBridge = variant === 'panel';

  if ((kind === 'html' || isMcpApp) && /<!doctype|<html/i.test(content)) {
    return injectCspIntoHtmlDocument(content, includeResizeBridge);
  }

  const baseCss = `
    :root { color-scheme: ${tokens.colorScheme}; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: ${kind === 'svg' && variant === 'preview' ? '0' : '14px 16px'};
      background: ${tokens.bg};
      color: ${tokens.ink};
      font-family: ${tokens.fontUi};
      font-size: 14.5px;
      line-height: 1.55;
      overflow-x: hidden;
    }
    h1, h2, h3, h4 { margin: 0 0 10px; font-weight: 600; line-height: 1.3; }
    p, ul, blockquote { margin: 0 0 10px; }
    ul { padding-left: 20px; }
    blockquote { border-left: 2px solid ${tokens.line}; padding-left: 12px; color: ${tokens.inkMuted}; }
    code { font-family: ${tokens.fontCode}; font-size: 13px; background: ${tokens.surfaceLow}; padding: 1px 5px; border-radius: 5px; }
    pre { margin: 0 0 10px; padding: 12px; border: 1px solid ${tokens.line}; border-radius: 10px; background: ${tokens.surfaceLow}; overflow-x: auto; }
    pre code { background: transparent; padding: 0; }
    .md-link { text-decoration: underline; color: ${tokens.inkMuted}; }
    svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
  `;

  let bodyHtml = '';
  if (kind === 'svg') {
    bodyHtml = content;
  } else if (kind === 'markdown') {
    bodyHtml = markdownToSafeHtml(content);
  } else if (kind === 'mermaid') {
    bodyHtml = mermaidToSafeHtml(content);
  } else {
    bodyHtml = content;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${STRICT_CSP}">
<style>${baseCss}</style>
</head>
<body>
${bodyHtml}
${includeResizeBridge ? buildResizeBridgeScript() : ''}
</body>
</html>`;
}

/**
 * Unified sealed iframe for Artifacts and MCP Apps (SEP-1865).
 * Strictly enforces `sandbox="allow-scripts"` WITHOUT `allow-same-origin`.
 */
export function SandboxedFrame({
  title,
  kind,
  content,
  mimeType,
  variant = 'panel',
  onStatusMessage,
  onAppMessage,
}: SandboxedFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [tokens, setTokens] = useState<ResolvedThemeTokens>(() => readThemeTokens());
  const [panelHeight, setPanelHeight] = useState<number>(360);

  useEffect(() => {
    const update = (): void => {
      setTokens(readThemeTokens());
    };
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener('change', update);
    return () => {
      observer.disconnect();
      mq?.removeEventListener('change', update);
    };
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent): void => {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow || event.source !== targetWindow) {
        return;
      }
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') {
        return;
      }

      const method = typeof data.method === 'string' ? data.method : '';
      const hasId = 'id' in data && data.id !== undefined;
      const params =
        typeof data.params === 'object' && data.params !== null
          ? (data.params as Record<string, unknown>)
          : {};

      if (method === 'ui/initialize' && hasId) {
        targetWindow.postMessage(
          {
            jsonrpc: '2.0',
            id: data.id,
            result: {
              protocolVersion: '2025-11-21',
              hostInfo: { name: 'Cake', version: '2.0.0' },
              hostCapabilities: { openLinks: false, logging: true },
              hostContext: { theme: tokens.colorScheme },
            },
          },
          '*',
        );
        return;
      }

      if (
        (method === 'ui/size-changed' || method === 'ui/notifications/size-changed') &&
        variant === 'panel'
      ) {
        const nextHeight =
          typeof params.height === 'number' && Number.isFinite(params.height)
            ? Math.min(820, Math.max(180, Math.ceil(params.height)))
            : null;
        if (nextHeight !== null) {
          setPanelHeight(nextHeight);
        }
        if (hasId) {
          targetWindow.postMessage({ jsonrpc: '2.0', id: data.id, result: {} }, '*');
        }
        return;
      }

      if (method === 'ui/message' || method === 'notifications/message') {
        const rawText =
          typeof params.text === 'string'
            ? params.text
            : typeof params.message === 'string'
              ? params.message
              : null;
        if (rawText && onStatusMessage) {
          onStatusMessage(rawText.slice(0, 160));
        }
        if (method === 'ui/message' && rawText && onAppMessage) {
          onAppMessage(rawText.slice(0, 500));
        }
        if (hasId) {
          targetWindow.postMessage({ jsonrpc: '2.0', id: data.id, result: { accepted: false } }, '*');
        }
        return;
      }

      if (hasId) {
        targetWindow.postMessage(
          {
            jsonrpc: '2.0',
            id: data.id,
            error: { code: -32601, message: 'Method not available in sealed host' },
          },
          '*',
        );
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [tokens.colorScheme, variant, onStatusMessage, onAppMessage]);

  const srcDoc = useMemo(
    () => buildSrcDoc(kind, content, mimeType, tokens, variant),
    [kind, content, mimeType, tokens, variant],
  );

  return (
    <iframe
      ref={iframeRef}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      className={
        variant === 'preview' ? 'artifact-frame artifact-frame--preview' : 'artifact-frame artifact-frame--panel'
      }
      style={variant === 'panel' ? { minHeight: `${panelHeight}px` } : undefined}
    />
  );
}
