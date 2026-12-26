import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';

export interface WorkerBundleMetaResponse {
  version: string;
  sha256: string;
  sizeBytes: number;
  updatedAt: string;
}

let cachedBundleMeta:
  | {
      bundlePath: string;
      mtimeMs: number;
      size: number;
      meta: WorkerBundleMetaResponse;
    }
  | undefined;

function resolveWorkerBundlePath(): string | null {
  const candidates = [
    process.env.CAKE_WORKER_BUNDLE_PATH?.trim(),
    '/app/packages/worker/dist/cake-worker-bundle.mjs',
    path.resolve(import.meta.dirname, '../../../../packages/worker/dist/cake-worker-bundle.mjs'),
    path.resolve(process.cwd(), 'packages/worker/dist/cake-worker-bundle.mjs'),
    path.resolve(process.cwd(), '../../packages/worker/dist/cake-worker-bundle.mjs'),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore unreadable candidate path.
    }
  }
  return null;
}

function resolveWorkerVersion(): string {
  const candidates = [
    '/app/packages/worker/package.json',
    path.resolve(import.meta.dirname, '../../../../packages/worker/package.json'),
    path.resolve(process.cwd(), 'packages/worker/package.json'),
    path.resolve(process.cwd(), '../../packages/worker/package.json'),
  ];

  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate)) {
        const raw = JSON.parse(fsSync.readFileSync(candidate, 'utf8')) as { version?: unknown };
        if (typeof raw.version === 'string' && raw.version.trim().length > 0) {
          return raw.version.trim();
        }
      }
    } catch {
      // Try next candidate.
    }
  }
  return '0.1.0-alpha.1';
}

async function getWorkerBundleMeta(bundlePath: string): Promise<WorkerBundleMetaResponse> {
  const stat = await fs.stat(bundlePath);
  if (
    cachedBundleMeta &&
    cachedBundleMeta.bundlePath === bundlePath &&
    cachedBundleMeta.mtimeMs === stat.mtimeMs &&
    cachedBundleMeta.size === stat.size
  ) {
    return cachedBundleMeta.meta;
  }

  const bytes = await fs.readFile(bundlePath);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex').toLowerCase();
  const meta: WorkerBundleMetaResponse = {
    version: resolveWorkerVersion(),
    sha256,
    sizeBytes: bytes.byteLength,
    updatedAt: stat.mtime.toISOString(),
  };

  cachedBundleMeta = {
    bundlePath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    meta,
  };
  return meta;
}

/**
 * Strictly sanitizes a 6-digit pairing code query parameter.
 */
export function sanitizePairingCode(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const digits = raw.replace(/\D+/g, '').slice(0, 6);
  return /^\d{6}$/.test(digits) ? digits : '';
}

/**
 * Strictly sanitizes an optional worker name (alphanumeric, space, dash, underscore, dot).
 * Never contains quotes or shell metacharacters.
 */
export function sanitizeWorkerName(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw
    .replace(/[^a-zA-Z0-9 _.-]/g, '')
    .trim()
    .slice(0, 64);
}

/**
 * Strictly sanitizes an optional workspace root path (alphanumeric and path-safe chars only).
 * Never contains quotes, `$`, backticks, `;`, `&`, `|`, `<`, `>`, or control chars.
 */
export function sanitizeRootPath(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw
    .replace(/[^a-zA-Z0-9_./\\: -]/g, '')
    .trim()
    .slice(0, 260);
}

function resolveHubOrigin(request: FastifyRequest): string {
  const protoHeader = request.headers['x-forwarded-proto'];
  const rawProto =
    typeof protoHeader === 'string'
      ? protoHeader.split(',')[0]?.trim().toLowerCase()
      : request.protocol;
  const proto = rawProto === 'https' ? 'https' : 'http';

  const fwdHost = request.headers['x-forwarded-host'];
  const hostHeader =
    typeof fwdHost === 'string'
      ? fwdHost.split(',')[0]?.trim()
      : typeof request.headers.host === 'string'
        ? request.headers.host.trim()
        : '';

  if (hostHeader && /^[a-zA-Z0-9.:_-]+$/.test(hostHeader)) {
    try {
      const url = new URL(`${proto}://${hostHeader}`);
      if (/^https?:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?$/.test(url.origin)) {
        return url.origin;
      }
    } catch {
      // Fall through to PUBLIC_URL fallback.
    }
  }

  const publicUrl = process.env.PUBLIC_URL?.trim();
  if (publicUrl) {
    try {
      const url = new URL(publicUrl);
      if (/^https?:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?$/.test(url.origin)) {
        return url.origin;
      }
    } catch {
      // Fall through to localhost default.
    }
  }

  return 'http://127.0.0.1:3100';
}

function buildPowerShellInstaller(params: {
  readonly origin: string;
  readonly code: string;
  readonly root: string;
  readonly name: string;
}): string {
  const rootBlock = params.root
    ? `$RootPath = '${params.root}'`
    : `$RootPath = (Get-Location).Path`;

  const nameArgs = params.name ? ` --name '${params.name}'` : '';
  const namePairArgs = params.name ? `, '--name', '${params.name}'` : '';

  const pairOrUpdateBlock = params.code
    ? `$PairCode = '${params.code}'
if ($PairCode -notmatch '^\\d{6}$') {
  Write-Error 'Pairing code must be a 6-digit number.'
  exit 1
}

& node $WorkerPath service install --state-dir $WorkerDir --hub $HubUrl
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

Write-Host "Pairing and starting worker for $RootPath ..."
$pairArgs = @($WorkerPath, 'pair', '--hub', $HubUrl, '--code', $PairCode, '--root', $RootPath${namePairArgs})
& node @pairArgs
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}`
    : `$IdentityPath = Join-Path $WorkerDir 'identity.json'
$AlreadyPaired = $false
if (Test-Path $IdentityPath) {
  try {
    $idJson = Get-Content -Path $IdentityPath -Raw | ConvertFrom-Json
    if (-not [string]::IsNullOrWhiteSpace($idJson.workerId) -and -not [string]::IsNullOrWhiteSpace($idJson.hubPublicKeyPem)) {
      $AlreadyPaired = $true
    }
  } catch {
    $AlreadyPaired = $false
  }
}

$PairCode = $env:CAKE_PAIR_CODE
if ($AlreadyPaired -and [string]::IsNullOrWhiteSpace($PairCode)) {
  Write-Host 'Updated cake-worker cleanly!'
  & node $WorkerPath service install --state-dir $WorkerDir --hub $HubUrl
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
  Write-Host 'Starting cake-worker...'
  & node $WorkerPath start --state-dir $WorkerDir --hub $HubUrl
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
} else {
  if ([string]::IsNullOrWhiteSpace($PairCode)) {
    $PairCode = (Read-Host 'Enter 6-digit pairing code from Cake Hub').Trim()
  }
  if ($PairCode -notmatch '^\\d{6}$') {
    Write-Error 'Pairing code must be a 6-digit number.'
    exit 1
  }

  & node $WorkerPath service install --state-dir $WorkerDir --hub $HubUrl
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }

  Write-Host "Pairing and starting worker for $RootPath ..."
  $pairArgs = @($WorkerPath, 'pair', '--hub', $HubUrl, '--code', $PairCode, '--root', $RootPath${namePairArgs})
  & node @pairArgs
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
}`;

  return `$ErrorActionPreference = 'Stop'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error 'Node.js >= 20 is required. Install it with: winget install OpenJS.NodeJS.LTS'
  exit 1
}

$nodeVersionRaw = (& node -v).Trim() -replace '^v', ''
$nodeMajor = 0
if (-not [int]::TryParse(($nodeVersionRaw.Split('.')[0]), [ref]$nodeMajor) -or $nodeMajor -lt 20) {
  Write-Error "Node.js >= 20 is required (found v$nodeVersionRaw). Upgrade with: winget install OpenJS.NodeJS.LTS"
  exit 1
}

$HubUrl = '${params.origin}'
$MetaUrl = '${params.origin}/downloads/cake-worker.meta.json'
$DownloadUrl = '${params.origin}/downloads/cake-worker.mjs'
${rootBlock}

$WorkerDir = Join-Path $HOME '.cake-worker'
New-Item -ItemType Directory -Force -Path $WorkerDir | Out-Null
$WorkerPath = Join-Path $WorkerDir 'cake-worker.mjs'
$TmpWorkerPath = "$WorkerPath.tmp.$PID"

Write-Host "Fetching worker metadata from $MetaUrl ..."
$meta = Invoke-RestMethod -UseBasicParsing -Uri $MetaUrl
$expectedSha = ([string]$meta.sha256).Trim().ToLowerInvariant()
if ($expectedSha -notmatch '^[a-f0-9]{64}$') {
  Write-Error 'Invalid SHA-256 metadata returned by Hub.'
  exit 1
}

Write-Host "Downloading cake-worker ($($meta.version)) from $DownloadUrl ..."
Invoke-WebRequest -UseBasicParsing -Uri $DownloadUrl -OutFile $TmpWorkerPath

$actualSha = (Get-FileHash -Path $TmpWorkerPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualSha -ne $expectedSha) {
  Remove-Item -Force -ErrorAction SilentlyContinue $TmpWorkerPath
  Write-Error "SHA-256 verification failed! Expected $expectedSha, got $actualSha"
  exit 1
}

Move-Item -Force -Path $TmpWorkerPath -Destination $WorkerPath

$BinDir = Join-Path $WorkerDir 'bin'
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$ShimPath = Join-Path $BinDir 'cake-worker.cmd'
$ShimContent = "@echo off\`r\`nnode \`"$WorkerPath\`" %*\`r\`n"
[System.IO.File]::WriteAllText($ShimPath, $ShimContent, [System.Text.Encoding]::ASCII)

$UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$PathParts = @()
if (-not [string]::IsNullOrWhiteSpace($UserPath)) {
  $PathParts = $UserPath -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
}
$HasBin = $false
foreach ($part in $PathParts) {
  if ($part.Trim().TrimEnd('\\').Equals($BinDir.TrimEnd('\\'), [System.StringComparison]::OrdinalIgnoreCase)) {
    $HasBin = $true
    break
  }
}
if (-not $HasBin) {
  $NewUserPath = if ([string]::IsNullOrWhiteSpace($UserPath)) { $BinDir } else { "$UserPath;$BinDir" }
  [Environment]::SetEnvironmentVariable('Path', $NewUserPath, 'User')
  $env:Path = "$env:Path;$BinDir"
  Write-Host "Added $BinDir to User PATH."
}

${pairOrUpdateBlock}
# cake-worker pair --hub '${params.origin}' --code '${params.code || '<6-digit>'}' --root '${params.root || '.'}'${nameArgs}
`;
}

function buildPosixInstaller(params: {
  readonly origin: string;
  readonly code: string;
  readonly root: string;
  readonly name: string;
}): string {
  const codeBlock = params.code
    ? `PAIR_CODE='${params.code}'`
    : `PAIR_CODE="\${CAKE_PAIR_CODE:-}"
if [ -z "$PAIR_CODE" ]; then
  printf 'Enter 6-digit pairing code from Cake Hub: '
  read -r PAIR_CODE
fi`;

  const rootBlock = params.root
    ? `ROOT_PATH='${params.root}'`
    : `ROOT_PATH="$PWD"`;

  const nameArgs = params.name ? ` --name '${params.name}'` : '';

  return `#!/usr/bin/env sh
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 20 is required. Install from https://nodejs.org/ and re-run." >&2
  exit 1
fi

NODE_VER=$(node -v)
NODE_MAJOR=$(printf '%s' "$NODE_VER" | sed 's/^v//' | cut -d. -f1)
if [ -z "$NODE_MAJOR" ] || [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Error: Node.js >= 20 is required (found $NODE_VER)." >&2
  exit 1
fi

HUB_URL='${params.origin}'
META_URL='${params.origin}/downloads/cake-worker.meta.json'
DOWNLOAD_URL='${params.origin}/downloads/cake-worker.mjs'
${codeBlock}
case "$PAIR_CODE" in
  [0-9][0-9][0-9][0-9][0-9][0-9]) ;;
  *)
    echo "Error: Pairing code must be a 6-digit number." >&2
    exit 1
    ;;
esac

${rootBlock}
WORKER_DIR="$HOME/.cake-worker"
mkdir -p "$WORKER_DIR"
WORKER_PATH="$WORKER_DIR/cake-worker.mjs"
TMP_PATH="$WORKER_PATH.tmp.$$"
META_PATH="$WORKER_DIR/cake-worker.meta.json.tmp.$$"

fetch_file() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$2" "$1"
  else
    echo "Error: curl or wget is required to download cake-worker." >&2
    exit 1
  fi
}

echo "Downloading cake-worker from $DOWNLOAD_URL ..."
fetch_file "$META_URL" "$META_PATH"
fetch_file "$DOWNLOAD_URL" "$TMP_PATH"

if ! node -e '
const fs = require("node:fs");
const crypto = require("node:crypto");
const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const expected = String(meta.sha256 || "").trim().toLowerCase();
if (!/^[a-f0-9]{64}$/.test(expected)) {
  console.error("Invalid SHA-256 metadata returned by Hub.");
  process.exit(1);
}
const actual = crypto.createHash("sha256").update(fs.readFileSync(process.argv[2])).digest("hex").toLowerCase();
if (actual !== expected) {
  console.error("SHA-256 verification failed! Expected " + expected + ", got " + actual);
  process.exit(1);
}
' "$META_PATH" "$TMP_PATH"; then
  rm -f "$META_PATH" "$TMP_PATH"
  exit 1
fi

rm -f "$META_PATH"
mv -f "$TMP_PATH" "$WORKER_PATH"

LOCAL_BIN_DIR="$HOME/.local/bin"
mkdir -p "$LOCAL_BIN_DIR"
cat > "$LOCAL_BIN_DIR/cake-worker" << 'EOF'
#!/usr/bin/env sh
exec node "$HOME/.cake-worker/cake-worker.mjs" "$@"
EOF
chmod +x "$LOCAL_BIN_DIR/cake-worker"

node "$WORKER_PATH" service install --state-dir "$WORKER_DIR" --hub "$HUB_URL" >/dev/null 2>&1 || true

echo "Pairing and starting worker for $ROOT_PATH ..."
exec node "$WORKER_PATH" pair --hub "$HUB_URL" --code "$PAIR_CODE" --root "$ROOT_PATH"${nameArgs}
`;
}

export function registerInstallerRoutes(app: FastifyInstance): void {
  app.get('/downloads/cake-worker.meta.json', async (_request, reply) => {
    const bundlePath = resolveWorkerBundlePath();
    if (!bundlePath) {
      return reply.status(404).send({
        error: 'Worker bundle (cake-worker-bundle.mjs) is not available on this Hub.',
      });
    }
    const meta = await getWorkerBundleMeta(bundlePath);
    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Cache-Control', 'no-cache')
      .send(meta);
  });

  app.get('/downloads/cake-worker.mjs', async (_request, reply) => {
    const bundlePath = resolveWorkerBundlePath();
    if (!bundlePath) {
      return reply.status(404).send({
        error: 'Worker bundle (cake-worker-bundle.mjs) is not available on this Hub.',
      });
    }
    const content = await fs.readFile(bundlePath, 'utf8');
    return reply
      .header('Content-Type', 'application/javascript; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .send(content);
  });

  app.get('/install-worker.ps1', async (request, reply) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const origin = resolveHubOrigin(request);
    const code = sanitizePairingCode(query.code);
    const root = sanitizeRootPath(query.root);
    const name = sanitizeWorkerName(query.name);

    const script = buildPowerShellInstaller({ origin, code, root, name });
    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .send(script);
  });

  app.get('/install-worker.sh', async (request, reply) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const origin = resolveHubOrigin(request);
    const code = sanitizePairingCode(query.code);
    const root = sanitizeRootPath(query.root);
    const name = sanitizeWorkerName(query.name);

    const script = buildPosixInstaller({ origin, code, root, name });
    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .send(script);
  });
}
