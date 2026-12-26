import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DesktopUpdateInfo } from './bridge-types.js';
import { isAllowedExternalUrl } from './url-utils.js';

export const DEFAULT_DESKTOP_RELEASES_URL =
  'https://api.github.com/repos/Tctcl/cake-harness/releases?per_page=10';

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  body?: string | null;
  assets?: GitHubReleaseAsset[];
}

export interface CheckDesktopUpdateOptions {
  currentVersion: string;
  platform: NodeJS.Platform;
  fetchFn?: typeof fetch;
  releasesUrl?: string;
}

export interface DownloadAndLaunchUpdateOptions {
  downloadUrl: string;
  sha256Url?: string | null | undefined;
  assetName: string;
  tempDir?: string | undefined;
  fetchFn?: typeof fetch;
  launchFn?: (filePath: string, args: string[]) => void | Promise<void>;
}

export interface DownloadAndLaunchUpdateResult {
  filePath: string;
  sha256Verified: boolean;
}

function normalizeTagVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeTagVersion(raw).split('+', 1)[0];
  if (!cleaned) {
    return null;
  }
  const dashIndex = cleaned.indexOf('-');
  const corePart = dashIndex === -1 ? cleaned : cleaned.slice(0, dashIndex);
  const prePart = dashIndex === -1 ? '' : cleaned.slice(dashIndex + 1);

  const coreSegments = corePart.split('.');
  if (coreSegments.length !== 3) {
    return null;
  }
  const [majRaw, minRaw, patRaw] = coreSegments;
  if (!majRaw || !minRaw || !patRaw || !/^\d+$/.test(majRaw) || !/^\d+$/.test(minRaw) || !/^\d+$/.test(patRaw)) {
    return null;
  }
  const prerelease = prePart === '' ? [] : prePart.split('.');
  if (prerelease.some((id) => id.length === 0)) {
    return null;
  }

  return {
    major: Number(majRaw),
    minor: Number(minRaw),
    patch: Number(patRaw),
    prerelease,
  };
}

/**
 * Compares two SemVer 2.0.0 strings (with optional leading `v`), supporting prereleases.
 * Returns -1 if `a < b`, 0 if equal, 1 if `a > b`.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Invalid semver comparison: '${a}' vs '${b}'`);
  }

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const maxLen = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < maxLen; i += 1) {
    const idA = aPre[i];
    const idB = bPre[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const aNum = /^\d+$/.test(idA);
    const bNum = /^\d+$/.test(idB);
    if (aNum && bNum) {
      const na = Number(idA);
      const nb = Number(idB);
      if (na !== nb) return na < nb ? -1 : 1;
      continue;
    }
    if (aNum !== bNum) {
      return aNum ? -1 : 1;
    }
    return idA < idB ? -1 : 1;
  }

  return 0;
}

interface MatchedReleaseAssets {
  assetName: string;
  downloadUrl: string;
  sha256Url: string | null;
}

function selectReleaseAssets(
  assets: GitHubReleaseAsset[],
  platform: NodeJS.Platform,
): MatchedReleaseAssets | null {
  const validAssets = assets.filter(
    (asset): asset is { name: string; browser_download_url: string } =>
      typeof asset.name === 'string' &&
      asset.name.length > 0 &&
      typeof asset.browser_download_url === 'string' &&
      isAllowedExternalUrl(asset.browser_download_url),
  );

  let installer: { name: string; browser_download_url: string } | undefined;

  if (platform === 'win32') {
    const exeAssets = validAssets.filter((a) => a.name.toLowerCase().endsWith('.exe'));
    installer =
      exeAssets.find((a) => {
        const lower = a.name.toLowerCase();
        return lower.includes('setup') && !lower.includes('portable');
      }) ??
      exeAssets.find((a) => !a.name.toLowerCase().includes('portable'));
  } else if (platform === 'darwin') {
    installer = validAssets.find((a) => a.name.toLowerCase().endsWith('.dmg'));
  } else if (platform === 'linux') {
    installer = validAssets.find((a) => a.name.toLowerCase().endsWith('.appimage'));
  }

  if (!installer) {
    return null;
  }

  const installerLower = installer.name.toLowerCase();
  const installerStem = installerLower.replace(/\.[^.]+$/, '');

  const shaAsset =
    validAssets.find((a) => a.name.toLowerCase() === `${installerLower}.sha256`) ??
    validAssets.find((a) => {
      const lower = a.name.toLowerCase();
      return lower.endsWith('.sha256') && lower.includes(installerStem);
    }) ??
    validAssets.find((a) => {
      const lower = a.name.toLowerCase();
      return lower === 'sha256sums' || lower === 'sha256sums.txt' || lower.endsWith('.sha256');
    });

  return {
    assetName: installer.name,
    downloadUrl: installer.browser_download_url,
    sha256Url: shaAsset?.browser_download_url ?? null,
  };
}

/**
 * Checks GitHub Releases (including prereleases) for a newer desktop installer asset.
 */
export async function checkForDesktopUpdate(
  options: CheckDesktopUpdateOptions,
): Promise<DesktopUpdateInfo> {
  const currentVersion = normalizeTagVersion(options.currentVersion);
  const fetchFn = options.fetchFn ?? fetch;
  const releasesUrl =
    options.releasesUrl?.trim() ||
    process.env.CAKE_DESKTOP_RELEASES_URL?.trim() ||
    DEFAULT_DESKTOP_RELEASES_URL;

  const response = await fetchFn(releasesUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `Cake-Desktop/${currentVersion}`,
    },
  });

  if (!response.ok) {
    throw new Error(`Update check failed with HTTP ${response.status}`);
  }

  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) {
    throw new Error('Unexpected GitHub Releases response format');
  }

  let best: {
    version: string;
    releaseUrl: string | null;
    releaseNotes: string | null;
    assets: MatchedReleaseAssets;
  } | null = null;

  for (const item of payload as GitHubRelease[]) {
    if (!item || item.draft || typeof item.tag_name !== 'string') {
      continue;
    }
    const candidateVersion = normalizeTagVersion(item.tag_name);
    if (!parseSemver(candidateVersion)) {
      continue;
    }
    if (compareSemver(candidateVersion, currentVersion) <= 0) {
      continue;
    }

    const matchedAssets = selectReleaseAssets(item.assets ?? [], options.platform);
    if (!matchedAssets) {
      continue;
    }

    if (!best || compareSemver(candidateVersion, best.version) > 0) {
      best = {
        version: candidateVersion,
        releaseUrl:
          typeof item.html_url === 'string' && isAllowedExternalUrl(item.html_url)
            ? item.html_url
            : null,
        releaseNotes: typeof item.body === 'string' ? item.body : null,
        assets: matchedAssets,
      };
    }
  }

  if (!best) {
    return {
      updateAvailable: false,
      currentVersion,
      latestVersion: currentVersion,
      releaseUrl: null,
      assetName: null,
      downloadUrl: null,
      sha256Url: null,
      releaseNotes: null,
    };
  }

  return {
    updateAvailable: true,
    currentVersion,
    latestVersion: best.version,
    releaseUrl: best.releaseUrl,
    assetName: best.assets.assetName,
    downloadUrl: best.assets.downloadUrl,
    sha256Url: best.assets.sha256Url,
    releaseNotes: best.releaseNotes,
  };
}

function extractExpectedSha256(checksumText: string, assetName: string): string | null {
  const lines = checksumText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return null;
  }

  const assetLower = assetName.toLowerCase();
  const matchingLine =
    lines.find((line) => line.toLowerCase().includes(assetLower)) ??
    (lines.length === 1 ? lines[0] : undefined);

  if (!matchingLine) {
    return null;
  }

  const match = /\b([a-fA-F0-9]{64})\b/.exec(matchingLine);
  return match?.[1]?.toLowerCase() ?? null;
}

/**
 * Downloads a desktop installer asset, fails closed on SHA-256 mismatch when provided,
 * and launches the Windows NSIS installer with `/UPDATED`.
 */
export async function downloadAndLaunchDesktopUpdate(
  options: DownloadAndLaunchUpdateOptions,
): Promise<DownloadAndLaunchUpdateResult> {
  if (!isAllowedExternalUrl(options.downloadUrl)) {
    throw new Error('Invalid update download URL');
  }

  const safeAssetName = path.basename(options.assetName.trim());
  if (!safeAssetName || safeAssetName === '.' || safeAssetName === '..') {
    throw new Error('Invalid update asset name');
  }

  const fetchFn = options.fetchFn ?? fetch;
  const targetDir = options.tempDir ?? path.join(os.tmpdir(), 'cake-desktop-updates');
  await fs.mkdir(targetDir, { recursive: true });
  const filePath = path.join(targetDir, safeAssetName);

  const downloadRes = await fetchFn(options.downloadUrl);
  if (!downloadRes.ok) {
    throw new Error(`Failed to download update installer (HTTP ${downloadRes.status})`);
  }

  const bytes = Buffer.from(await downloadRes.arrayBuffer());
  await fs.writeFile(filePath, bytes);

  let sha256Verified = false;
  if (options.sha256Url) {
    if (!isAllowedExternalUrl(options.sha256Url)) {
      await fs.rm(filePath, { force: true }).catch(() => undefined);
      throw new Error('Invalid SHA-256 checksum URL');
    }

    const shaRes = await fetchFn(options.sha256Url);
    if (!shaRes.ok) {
      await fs.rm(filePath, { force: true }).catch(() => undefined);
      throw new Error(`Failed to download SHA-256 checksum (HTTP ${shaRes.status})`);
    }

    const shaText = await shaRes.text();
    const expectedHash = extractExpectedSha256(shaText, safeAssetName);
    if (!expectedHash) {
      await fs.rm(filePath, { force: true }).catch(() => undefined);
      throw new Error(`Could not parse SHA-256 checksum for ${safeAssetName}`);
    }

    const actualHash = createHash('sha256').update(bytes).digest('hex').toLowerCase();
    if (actualHash !== expectedHash) {
      await fs.rm(filePath, { force: true }).catch(() => undefined);
      throw new Error(
        `SHA-256 checksum mismatch for ${safeAssetName}: expected ${expectedHash}, got ${actualHash}`,
      );
    }
    sha256Verified = true;
  }

  if (options.launchFn) {
    await options.launchFn(filePath, ['/UPDATED']);
  } else {
    const child = spawn(filePath, ['/UPDATED'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }

  return { filePath, sha256Verified };
}
