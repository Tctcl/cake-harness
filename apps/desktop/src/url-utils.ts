/**
 * Validates and normalizes a Hub HTTP(S) URL.
 * Strips trailing slashes while preserving path prefixes when present.
 */
export function normalizeHubUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Hub URL is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid URL starting with http:// or https://');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Hub URL must use http:// or https://');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}${parsed.search}${parsed.hash}`;
}

/**
 * Returns true only for http:// or https:// URLs safe to open in the OS browser.
 */
export function isAllowedExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Returns true when `targetUrl` shares the same origin as the configured `hubUrl`.
 */
export function isSameHubOrigin(targetUrl: string, hubUrl: string): boolean {
  try {
    return new URL(targetUrl).origin === new URL(hubUrl).origin;
  } catch {
    return false;
  }
}
