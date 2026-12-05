import { z } from 'zod'

import type { SecretBox } from './auth/secret-box.js'
import { createSecretBox } from './auth/secret-box.js'

import type { DockerConnection } from './environments/docker-connection.js'
import { parseDockerConnection } from './environments/docker-connection.js'
import { dockerHostOf } from './environments/ssh-access.js'
import type { SshPortRange } from './environments/ssh-ports.js'
import { parseSshPortRange } from './environments/ssh-ports.js'
import type { TerminalLimits } from './terminal/contract.js'

// A checkout's .env fills variables the process environment does not already set; it never overrides one. A missing
// file is the normal case in a container. Anything else (a file Node cannot read or parse) is a startup failure.
try {
  process.loadEnvFile()
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
}

const nodeEnvironments = ['development', 'test', 'production'] as const
const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const

type NodeEnvironment = (typeof nodeEnvironments)[number]
type LogLevel = (typeof logLevels)[number]

export interface Config {
  readonly nodeEnv: NodeEnvironment
  readonly host: string
  readonly port: number
  readonly logLevel: LogLevel
  /** Postgres for the durable log and Cake's tables; the backend has no storage without it. */
  readonly databaseUrl: string
  /** Postgres pool ceiling. */
  readonly databasePoolSize: number
  /** The Docker API this process provisions environments through. */
  readonly docker: DockerConnection
  /** The tooling image a new environment is created from unless it records another. */
  readonly workspaceImage: string
  /** Where a workspace container reaches this backend for its documents, or `null` when it is not wired to fetch them. */
  readonly workspaceBackendUrl: string | null
  /** The Docker network the backend is reachable on from a workspace container, or `null` for Docker's default. */
  readonly workspaceNetwork: string | null
  /** Public hostname clients use for workspace SSH; defaults to DOMAIN, then the Docker host. */
  readonly sshHost: string
  /** Inclusive host ports that can be assigned, one permanently per environment. */
  readonly sshPortRange: SshPortRange
  /** Where this install's releases come from; a staging install tracks a moving tag instead of a version. */
  readonly channel: ReleaseChannel
  /** How this install is run. Nothing reads it but the sentence the update notice shows. */
  readonly deployment: DeploymentMode
  /** The release this install runs, or `undefined` when nothing said (a checkout, `pnpm dev`). */
  readonly version: string | undefined
  /** How often to ask whether a newer release exists; `0` turns the check off. */
  readonly updateCheckIntervalMs: number
  /** The secrets store this install reads credentials from, or `undefined` when nothing configured one. */
  readonly ciphergate: CipherGateConfig | undefined
  /** The built SPA to serve, or `undefined` when Vite serves the frontend in development. */
  readonly frontendDir: string | undefined
  /** Seals the second-factor secrets: with `.env` gone a database dump is not a second factor as well. */
  readonly secrets: SecretBox
  /** Whether `X-Forwarded-*` from the proxy is believed. Without it a cookie is never `Secure` behind TLS. */
  readonly trustProxy: boolean
  /**
   * Where the Library reads item manifests from: the pantry index, and the raw host its item files come from. Both are
   * configuration because a test serves them itself; nothing else may point them elsewhere.
   */
  readonly library: { readonly indexPath: string; readonly rawBaseUrl: string }
  /**
   * Where this install answers browsers, without a trailing slash. An MCP sign-in comes back to
   * `<publicUrl>/settings/mcp`, so it has to be reachable from the machine the browser runs on, not from the container.
   */
  readonly publicUrl: string
  /** How many terminals an environment may hold, how much output a reattach replays, and when an abandoned one ends. */
  readonly terminals: TerminalLimits
}

export interface CipherGateConfig {
  /** The REST API of the secrets store; the UI listener is not this. */
  readonly url: string
  /** The reader consumer's key. It opens the store, so it is the one secret `.env` keeps. */
  readonly token: string
}

export const releaseChannels = ['production', 'staging'] as const

export type ReleaseChannel = (typeof releaseChannels)[number]

/** The two ways `docs/deployment.md` documents: a Compose stack on a host, or a Coolify resource. */
export const deploymentModes = ['compose', 'coolify'] as const

export type DeploymentMode = (typeof deploymentModes)[number]

/**
 * An optional string that compose may hand through as `''`: an install that does not set it passes it on empty, and
 * that means "not configured", not "configured as empty".
 */
const optionalString = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

const environmentSchema = z.object({
  NODE_ENV: z.enum(nodeEnvironments).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce
    .number({ error: 'must be a number' })
    .int('must be an integer')
    .min(1, 'must be between 1 and 65535')
    .max(65_535, 'must be between 1 and 65535')
    .default(8080),
  LOG_LEVEL: z.enum(logLevels).default('info'),
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: 'must be a postgres:// or postgresql:// URL',
  }),
  DATABASE_POOL_SIZE: z.coerce
    .number({ error: 'must be a number' })
    .int('must be an integer')
    .min(1, 'must be between 1 and 100')
    .max(100, 'must be between 1 and 100')
    .default(10),
  DOCKER_HOST: z.string().min(1).default('unix:///var/run/docker.sock'),
  // The local development image the agent workspace is built as; an install sets this to the released tag.
  WORKSPACE_IMAGE: z.string().min(1).default('cake-harness/dev-env:dev'),
  // Both or neither: a container that cannot resolve the backend gets no documents and boots without them.
  WORKSPACE_BACKEND_URL: z.url({ protocol: /^https?$/, error: 'must be an http:// or https:// URL' }).optional(),
  WORKSPACE_NETWORK: z.string().min(1).optional(),
  // The install's public hostname. Local development normally leaves it unset and connects to the Docker host.
  DOMAIN: optionalString(z.string().min(1)),
  CAKE_SSH_HOST: optionalString(z.string().min(1)),
  CAKE_SSH_PORT_RANGE: z.string().default('22000-22999'),
  CAKE_CHANNEL: z.enum(releaseChannels).default('production'),
  // A checkout runs compose, so an install that says nothing still gets a truthful update notice.
  CAKE_DEPLOYMENT: z.enum(deploymentModes).default('compose'),
  // Absent in a checkout and empty on a staging install, which follows a moving tag: there is nothing to compare
  // against, so the check reports that instead of guessing. Compose hands an empty variable through as ''.
  CAKE_VERSION: optionalString(z.string().regex(/^\d+\.\d+\.\d+$/, 'must be X.Y.Z')),
  UPDATE_CHECK_INTERVAL_MS: z.coerce
    .number({ error: 'must be a number' })
    .int('must be an integer')
    .min(0, 'must be 0 or more')
    .default(900_000),
  FRONTEND_DIR: z.string().min(1).optional(),
  // The Library: the pantry's published index, and the raw host item files are read from. Tests point both at a local
  // server; an install changes the index only through Settings → Library, never here.
  LIBRARY_INDEX_URL: z
    .url({ protocol: /^https?$/, error: 'must be an http:// or https:// URL' })
    .default('https://github.com/Tctcl/cake-pantry/releases/download/index/index.json'),
  LIBRARY_RAW_BASE_URL: z
    .url({ protocol: /^https?$/, error: 'must be an http:// or https:// URL' })
    .default('https://raw.githubusercontent.com/Tctcl/cake-pantry'),
  // Where a browser reaches this install. Unset, it falls back to DOMAIN over TLS, then to the loopback address the
  // backend listens on — the only two things this process can know without being told.
  PUBLIC_URL: optionalString(z.url({ protocol: /^https?$/, error: 'must be an http:// or https:// URL' })),
  // A shell is a resource. Eight tabs is more than a person reads and far fewer than a runaway loop can open, and the
  // idle timeout is what stops a forgotten tab from holding a container open for a week.
  TERMINAL_MAX_SESSIONS: z.coerce
    .number({ error: 'must be a number' })
    .int('must be an integer')
    .min(1, 'must be at least 1')
    .max(32, 'must be at most 32')
    .default(8),
  TERMINAL_SCROLLBACK_BYTES: z.coerce
    .number({ error: 'must be a number' })
    .int('must be an integer')
    .min(0, 'must be 0 or more')
    .max(4_194_304, 'must be at most 4194304')
    .default(262_144),
  TERMINAL_IDLE_TIMEOUT_MS: z.coerce
    .number({ error: 'must be a number' })
    .int('must be an integer')
    .min(0, 'must be 0 or more')
    .default(1_800_000),
  // Both or neither: a URL without a key cannot read anything, and a key without a URL has nowhere to send it.
  CIPHERGATE_URL: z.url({ protocol: /^https?$/, error: 'must be an http:// or https:// URL' }).optional(),
  CIPHERGATE_TOKEN: z.string().min(1).optional(),
  // Any passphrase: it is hashed to a 32-byte key, so length is a cost decision rather than a correctness one.
  SECRET_KEY: z.string().min(16, 'must be at least 16 characters').optional(),
  // Not `z.coerce.boolean()`: that turns the string "false" into `true`.
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
})

export class ConfigError extends Error {
  readonly issues: readonly string[]

  constructor(issues: readonly string[]) {
    super(`Invalid environment configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`)
    this.name = 'ConfigError'
    this.issues = issues
  }
}

// Environment variables are untyped strings, so validation happens once here and
// the rest of the process trusts the narrowed Config.
export function loadConfig(source: Record<string, string | undefined> = process.env): Config {
  const parsed = environmentSchema.safeParse(source)

  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    )
    throw new ConfigError(issues)
  }

  const docker = parseDockerConnection(parsed.data.DOCKER_HOST)
  if (docker === undefined) {
    throw new ConfigError(['DOCKER_HOST: must be unix:///path or tcp://host:port'])
  }

  const ciphergate = cipherGateConfig(parsed.data.CIPHERGATE_URL, parsed.data.CIPHERGATE_TOKEN)
  const workspace = workspaceWiring(parsed.data.WORKSPACE_BACKEND_URL, parsed.data.WORKSPACE_NETWORK)
  const sshPortRange = parseSshPortRange(parsed.data.CAKE_SSH_PORT_RANGE)
  if (sshPortRange === null) {
    throw new ConfigError(['CAKE_SSH_PORT_RANGE: must be FIRST-LAST with 1 <= FIRST <= LAST <= 65535'])
  }

  return {
    nodeEnv: parsed.data.NODE_ENV,
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    logLevel: parsed.data.LOG_LEVEL,
    databaseUrl: parsed.data.DATABASE_URL,
    databasePoolSize: parsed.data.DATABASE_POOL_SIZE,
    docker,
    workspaceImage: parsed.data.WORKSPACE_IMAGE,
    workspaceBackendUrl: workspace.backendUrl,
    workspaceNetwork: workspace.network,
    sshHost: parsed.data.CAKE_SSH_HOST ?? parsed.data.DOMAIN ?? dockerHostOf(docker),
    sshPortRange,
    channel: parsed.data.CAKE_CHANNEL,
    deployment: parsed.data.CAKE_DEPLOYMENT,
    version: parsed.data.CAKE_VERSION,
    updateCheckIntervalMs: parsed.data.UPDATE_CHECK_INTERVAL_MS,
    ciphergate,
    frontendDir: parsed.data.FRONTEND_DIR,
    secrets: secretBox(parsed.data.SECRET_KEY, parsed.data.NODE_ENV, parsed.data.DATABASE_URL),
    trustProxy: parsed.data.TRUST_PROXY,
    library: { indexPath: parsed.data.LIBRARY_INDEX_URL, rawBaseUrl: parsed.data.LIBRARY_RAW_BASE_URL },
    publicUrl: publicUrlOf(parsed.data.PUBLIC_URL, parsed.data.DOMAIN, parsed.data.PORT),
    terminals: {
      maxSessions: parsed.data.TERMINAL_MAX_SESSIONS,
      scrollbackBytes: parsed.data.TERMINAL_SCROLLBACK_BYTES,
      idleTimeoutMs: parsed.data.TERMINAL_IDLE_TIMEOUT_MS,
    },
  }
}

/** `PUBLIC_URL` wins, then the install's own domain, then the loopback address: a redirect needs an absolute origin. */
const publicUrlOf = (configured: string | undefined, domain: string | undefined, port: number): string => {
  if (configured !== undefined) return configured.replace(/\/+$/, '')
  if (domain !== undefined) return `https://${domain}`.replace(/\/+$/, '')

  return `http://127.0.0.1:${String(port)}`
}

/** Unwired when neither variable is set; setting only one is a startup failure, not a silent fallback. */
const workspaceWiring = (
  backendUrl: string | undefined,
  network: string | undefined,
): { readonly backendUrl: string | null; readonly network: string | null } => {
  if (backendUrl === undefined && network === undefined) return { backendUrl: null, network: null }
  if (backendUrl === undefined) throw new ConfigError(['WORKSPACE_BACKEND_URL: required when WORKSPACE_NETWORK is set'])
  if (network === undefined) throw new ConfigError(['WORKSPACE_NETWORK: required when WORKSPACE_BACKEND_URL is set'])

  // Containers append the environment's own path, so a trailing slash would double up.
  return { backendUrl: backendUrl.replace(/\/+$/, ''), network }
}

/** Absent when neither variable is set; a half-configured store is a startup failure, not a silent fallback. */
const cipherGateConfig = (url: string | undefined, token: string | undefined): CipherGateConfig | undefined => {
  if (url === undefined && token === undefined) return undefined
  if (url === undefined) throw new ConfigError(['CIPHERGATE_URL: required when CIPHERGATE_TOKEN is set'])
  if (token === undefined) throw new ConfigError(['CIPHERGATE_TOKEN: required when CIPHERGATE_URL is set'])

  // A trailing slash would double up when a path is appended.
  return { url: url.replace(/\/+$/, ''), token }
}

/**
 * Production refuses to start without a key: the alternative is a sealed secret nobody can open after a restart, or one
 * every install opens. Development derives a stable one from the database URL so a checkout runs without ceremony, and
 * says so once, because a made-up key silently protects nothing.
 */
const secretBox = (configured: string | undefined, nodeEnv: NodeEnvironment, databaseUrl: string): SecretBox => {
  if (configured !== undefined) return createSecretBox(configured)

  if (nodeEnv === 'production') {
    throw new ConfigError(['SECRET_KEY: required in production, and must stay the same across restarts'])
  }

  process.emitWarning('SECRET_KEY is not set: deriving one from DATABASE_URL for local use only', {
    code: 'CAKE_DERIVED_SECRET',
  })

  return createSecretBox(`development:${databaseUrl}`)
}
