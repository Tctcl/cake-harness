import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

export const UPDATE_RESTART_EXIT_CODE = 75;
export const AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface WorkerBundleMeta {
  version: string;
  sha256: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface CheckAndApplyWorkerUpdateOptions {
  hubUrl: string;
  targetScriptPath: string;
  fetchFn?: typeof fetch;
  currentSha256?: string;
}

export type WorkerUpdateResult =
  | {
      updated: false;
      reason: 'up_to_date';
      currentSha256: string;
      latestSha256: string;
      version: string;
    }
  | {
      updated: true;
      previousSha256: string | null;
      latestSha256: string;
      version: string;
    };

/**
 * Computes the lowercase hex SHA-256 digest of a file on disk.
 */
export async function computeFileSha256(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash('sha256').update(bytes).digest('hex').toLowerCase();
}

/**
 * Returns true if the executing script path is a standalone worker bundle
 * (`cake-worker.mjs` or `cake-worker-bundle.mjs`).
 */
export function isStandaloneBundlePath(scriptPath: string | undefined): boolean {
  if (!scriptPath) {
    return false;
  }
  const name = basename(scriptPath).toLowerCase();
  return name === 'cake-worker.mjs' || name === 'cake-worker-bundle.mjs';
}

function normalizeHttpBaseUrl(hubUrl: string): string {
  const trimmed = hubUrl.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol === 'ws:') {
    parsed.protocol = 'http:';
  } else if (parsed.protocol === 'wss:') {
    parsed.protocol = 'https:';
  } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported Hub URL protocol for updates: ${parsed.protocol}`);
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function parseWorkerMeta(raw: unknown): WorkerBundleMeta {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid cake-worker.meta.json payload');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.version !== 'string' || obj.version.trim().length === 0) {
    throw new Error('Invalid version in cake-worker.meta.json');
  }
  if (typeof obj.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(obj.sha256.trim())) {
    throw new Error('Invalid sha256 in cake-worker.meta.json');
  }
  const sizeBytes =
    typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes) && obj.sizeBytes >= 0
      ? obj.sizeBytes
      : 0;
  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : '';
  return {
    version: obj.version.trim(),
    sha256: obj.sha256.trim().toLowerCase(),
    sizeBytes,
    updatedAt,
  };
}

/**
 * Checks `${hubUrl}/downloads/cake-worker.meta.json` and, if newer bytes are available,
 * downloads `${hubUrl}/downloads/cake-worker.mjs`, strictly verifies its SHA-256
 * before writing anything to disk, writes a temp file, and atomically renames it onto
 * `targetScriptPath`.
 */
export async function checkAndApplyWorkerUpdate(
  options: CheckAndApplyWorkerUpdateOptions,
): Promise<WorkerUpdateResult> {
  const fetchImpl = options.fetchFn ?? fetch;
  const baseUrl = normalizeHttpBaseUrl(options.hubUrl);
  const metaUrl = `${baseUrl}/downloads/cake-worker.meta.json`;
  const bundleUrl = `${baseUrl}/downloads/cake-worker.mjs`;

  const metaRes = await fetchImpl(metaUrl);
  if (!metaRes.ok) {
    throw new Error(`Failed to fetch worker metadata (${metaRes.status} ${metaRes.statusText})`);
  }
  const meta = parseWorkerMeta(await metaRes.json());

  const currentSha256 = options.currentSha256
    ? options.currentSha256.trim().toLowerCase()
    : existsSync(options.targetScriptPath)
      ? await computeFileSha256(options.targetScriptPath)
      : null;

  if (currentSha256 !== null && currentSha256 === meta.sha256) {
    return {
      updated: false,
      reason: 'up_to_date',
      currentSha256,
      latestSha256: meta.sha256,
      version: meta.version,
    };
  }

  const bundleRes = await fetchImpl(bundleUrl);
  if (!bundleRes.ok) {
    throw new Error(`Failed to download worker bundle (${bundleRes.status} ${bundleRes.statusText})`);
  }

  const bytes = Buffer.from(await bundleRes.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error('Downloaded worker bundle is empty');
  }
  if (meta.sizeBytes > 0 && bytes.byteLength !== meta.sizeBytes) {
    throw new Error(
      `Worker update size mismatch: expected ${meta.sizeBytes} bytes, got ${bytes.byteLength}`,
    );
  }

  const downloadedSha256 = createHash('sha256').update(bytes).digest('hex').toLowerCase();
  if (downloadedSha256 !== meta.sha256) {
    throw new Error(
      `Worker update SHA-256 mismatch: expected ${meta.sha256}, got ${downloadedSha256}`,
    );
  }

  await mkdir(dirname(options.targetScriptPath), { recursive: true });
  const tmpPath = `${options.targetScriptPath}.tmp.${process.pid}`;
  try {
    await writeFile(tmpPath, bytes);
    await rename(tmpPath, options.targetScriptPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }

  return {
    updated: true,
    previousSha256: currentSha256,
    latestSha256: meta.sha256,
    version: meta.version,
  };
}
