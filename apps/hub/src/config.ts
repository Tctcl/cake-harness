import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { InstanceProfile } from '@cake/shared';

export type SecureCookiesMode = boolean | 'auto';

export interface HubConfig {
  readonly port: number;
  readonly host: string;
  readonly dataDir: string;
  readonly databaseUrl: string | undefined;
  readonly masterKey: Buffer;
  readonly webDistDir: string;
  readonly secureCookies: SecureCookiesMode;
  readonly nodeEnv: string;
  readonly instanceName: string;
  readonly instanceProfile: InstanceProfile;
  readonly defaultDashMcpName: string | null;
  readonly defaultDashMcpUrl: string | null;
  readonly bootstrapToken: string | null;
}

export interface ConfigOverrides {
  port?: number;
  host?: string;
  dataDir?: string;
  databaseUrl?: string;
  masterKey?: Buffer | string;
  webDistDir?: string;
  secureCookies?: SecureCookiesMode;
  nodeEnv?: string;
  instanceName?: string;
  instanceProfile?: InstanceProfile;
  defaultDashMcpName?: string | null;
  defaultDashMcpUrl?: string | null;
  bootstrapToken?: string | null;
}

function parseMasterKey(raw: string | Buffer): Buffer {
  if (Buffer.isBuffer(raw)) {
    if (raw.length < 32) {
      throw new Error('CAKE_MASTER_KEY buffer must be at least 32 bytes.');
    }
    return raw.length === 32 ? raw : crypto.createHash('sha256').update(raw).digest();
  }

  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64,}$/.test(trimmed) && trimmed.length % 2 === 0) {
    const decoded = Buffer.from(trimmed, 'hex');
    if (decoded.length === 32) {
      return decoded;
    }
    if (decoded.length > 32) {
      return crypto.createHash('sha256').update(decoded).digest();
    }
  }

  const utf8Bytes = Buffer.from(trimmed, 'utf8');
  if (utf8Bytes.length < 32) {
    throw new Error(
      'CAKE_MASTER_KEY must be at least 32 bytes (64 hex characters or 32+ UTF-8 bytes).',
    );
  }
  return utf8Bytes.length === 32
    ? utf8Bytes
    : crypto.createHash('sha256').update(utf8Bytes).digest();
}

function parsePort(raw: string | undefined): number {
  if (!raw || raw.trim() === '') {
    return 3100;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid PORT value: ${raw}`);
  }
  return parsed;
}

function parseSecureCookies(raw: string | undefined): SecureCookiesMode {
  if (!raw || raw.trim() === '' || raw.trim().toLowerCase() === 'auto') {
    return 'auto';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }
  throw new Error(`Invalid SECURE_COOKIES value: ${raw}`);
}

async function resolveOrCreateDevMasterKey(dataDir: string): Promise<Buffer> {
  await fs.mkdir(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, '.dev-master-key');
  try {
    const existing = await fs.readFile(keyPath, 'utf8');
    return parseMasterKey(existing);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const generated = crypto.randomBytes(32);
  await fs.writeFile(keyPath, `${generated.toString('hex')}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  }).catch(async (err: NodeJS.ErrnoException) => {
    if (err.code === 'EEXIST') {
      return;
    }
    throw err;
  });
  await fs.chmod(keyPath, 0o600).catch(() => undefined);

  console.warn(
    `[cake-hub] WARNING: CAKE_MASTER_KEY not set; generated dev key in ${keyPath} (0600). Set CAKE_MASTER_KEY in production.`,
  );
  const persisted = await fs.readFile(keyPath, 'utf8');
  return parseMasterKey(persisted);
}

/**
 * Loads Hub runtime configuration from environment variables and optional overrides.
 * Never logs secrets or master key material.
 */
export async function loadConfig(overrides: ConfigOverrides = {}): Promise<HubConfig> {
  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const port = overrides.port ?? parsePort(process.env.PORT);
  const host = overrides.host ?? process.env.HOST ?? '127.0.0.1';
  const dataDir = path.resolve(overrides.dataDir ?? process.env.DATA_DIR ?? './.cake-data');
  const databaseUrlRaw = overrides.databaseUrl ?? process.env.DATABASE_URL;
  const databaseUrl = databaseUrlRaw && databaseUrlRaw.trim() !== '' ? databaseUrlRaw.trim() : undefined;
  const defaultWebDist = path.resolve(import.meta.dirname, '../../web/dist');
  const webDistDir = path.resolve(
    overrides.webDistDir ?? process.env.WEB_DIST_DIR ?? defaultWebDist,
  );
  const secureCookies =
    overrides.secureCookies ??
    parseSecureCookies(process.env.CAKE_SECURE_COOKIES ?? process.env.SECURE_COOKIES);

  const rawInstanceName = overrides.instanceName ?? process.env.CAKE_INSTANCE_NAME;
  const instanceName =
    rawInstanceName && rawInstanceName.trim() !== '' ? rawInstanceName.trim() : 'Cake';

  const rawInstanceProfile = (
    overrides.instanceProfile ?? process.env.CAKE_INSTANCE_PROFILE
  )?.trim().toLowerCase();
  const instanceProfile: InstanceProfile =
    rawInstanceProfile === 'business' ? 'business' : 'personal';

  const rawDashMcpName =
    overrides.defaultDashMcpName !== undefined
      ? overrides.defaultDashMcpName
      : process.env.CAKE_DASH_MCP_NAME;
  const defaultDashMcpName =
    rawDashMcpName && rawDashMcpName.trim() !== '' ? rawDashMcpName.trim() : null;

  const rawDashMcpUrl =
    overrides.defaultDashMcpUrl !== undefined
      ? overrides.defaultDashMcpUrl
      : process.env.CAKE_DASH_MCP_URL;
  const defaultDashMcpUrl =
    rawDashMcpUrl && rawDashMcpUrl.trim() !== '' ? rawDashMcpUrl.trim() : null;

  const rawBootstrapToken =
    overrides.bootstrapToken !== undefined
      ? overrides.bootstrapToken
      : process.env.CAKE_BOOTSTRAP_TOKEN;
  const bootstrapToken =
    rawBootstrapToken && rawBootstrapToken.trim() !== '' ? rawBootstrapToken.trim() : null;

  const rawMaster = overrides.masterKey ?? process.env.CAKE_MASTER_KEY;
  let masterKey: Buffer;
  if (rawMaster !== undefined && (typeof rawMaster !== 'string' || rawMaster.trim() !== '')) {
    masterKey = parseMasterKey(rawMaster);
  } else if (nodeEnv === 'production') {
    throw new Error(
      'CAKE_MASTER_KEY is required when NODE_ENV=production (refusing to start without it).',
    );
  } else {
    masterKey = await resolveOrCreateDevMasterKey(dataDir);
  }

  return {
    port,
    host,
    dataDir,
    databaseUrl,
    masterKey,
    webDistDir,
    secureCookies,
    nodeEnv,
    instanceName,
    instanceProfile,
    defaultDashMcpName,
    defaultDashMcpUrl,
    bootstrapToken,
  };
}
