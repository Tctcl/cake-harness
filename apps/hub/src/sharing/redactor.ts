import type { PublicShareView, ShareScope, ThreadEvent } from '@cake/shared';

/**
 * Hard redaction allowlist for public shares (Sacred Zones #2 & #3).
 *
 * ALWAYS strips:
 * - `thought`
 * - `approval_requested`, `approval_resolved`
 * - `mode_changed`, `plan_proposed`, `plan_approved`
 * - `run_started`, `run_paused`, `run_resumed`, `run_completed`, `run_failed`
 *
 * ALWAYS includes: `user_message`, `assistant_message`, `assistant_delta`, `guest_notice`.
 * Conditionally includes `tool_call`/`tool_result`/`tool_output_delta` (`scope.toolCalls === true`)
 * and `artifact_emitted` (`scope.artifacts === true`).
 */
export function redactEventsForShare(
  events: readonly ThreadEvent[],
  scope: ShareScope,
): ThreadEvent[] {
  const out: ThreadEvent[] = [];

  for (const event of events) {
    switch (event.type) {
      case 'user_message':
      case 'assistant_message':
      case 'assistant_delta':
      case 'guest_notice':
        out.push(event);
        break;
      case 'tool_call':
      case 'tool_result':
      case 'tool_output_delta':
        if (scope.toolCalls === true) {
          out.push(event);
        }
        break;
      case 'artifact_emitted':
        if (scope.artifacts === true) {
          out.push(event);
        }
        break;
      case 'thought':
      case 'approval_requested':
      case 'approval_resolved':
      case 'mode_changed':
      case 'plan_proposed':
      case 'plan_approved':
      case 'run_started':
      case 'run_paused':
      case 'run_resumed':
      case 'run_completed':
      case 'run_failed':
        // Hard-stripped unconditionally so reasoning, approvals, modes, plans,
        // worker/env info, and credentials are never leaked to public viewers.
        break;
    }
  }

  return out;
}

/**
 * Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`) to prevent XSS in attributes and text.
 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function deriveSafeDescription(view: PublicShareView): string {
  for (const event of view.events) {
    if (event.type === 'assistant_message' || event.type === 'user_message') {
      const normalized = event.payload.text.replace(/\s+/g, ' ').trim();
      if (normalized.length > 0) {
        return normalized.length > 200 ? `${normalized.slice(0, 197)}...` : normalized;
      }
    }
  }
  const kindLabel = view.targetType === 'artifact' ? 'live artifact' : 'conversation';
  return `${view.ownerName} shared a ${kindLabel} on Cake.`;
}

/**
 * Injects escaped OpenGraph & Twitter meta tags into `<head>` solely from an already-redacted
 * `PublicShareView`.
 */
export function injectOpenGraphMeta(baseHtml: string, view: PublicShareView): string {
  const safeTitle = escapeHtml(view.title || 'Cake Share');
  const safeDescription = escapeHtml(deriveSafeDescription(view));

  const metaBlock = [
    `<meta property="og:title" content="${safeTitle}" />`,
    `<meta property="og:description" content="${safeDescription}" />`,
    '<meta name="twitter:card" content="summary" />',
  ].join('\n    ');

  if (/<\/head>/i.test(baseHtml)) {
    return baseHtml.replace(/<\/head>/i, () => `    ${metaBlock}\n  </head>`);
  }
  if (/<head[^>]*>/i.test(baseHtml)) {
    return baseHtml.replace(/<head[^>]*>/i, (match) => `${match}\n    ${metaBlock}`);
  }
  return `<!doctype html><html><head>${metaBlock}</head><body>${baseHtml}</body></html>`;
}
