import type { Context } from '@earendil-works/chord/context'
import type { ConversationId } from '@earendil-works/pi-durable'

import type { EnvironmentTarget } from './execution-env.js'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

/**
 * What the workspace container can do, as one probe answers it. An agent otherwise discovers all of this by failing:
 * whether there is a network, whether `sudo` needs a password, which toolchain is installed. Each of those costs a turn
 * and, worse, invites a wrong diagnosis from a silent success.
 */
export interface EnvironmentCapabilities {
  /** `/etc/os-release` PRETTY_NAME, or null when the file is unreadable. */
  readonly os: string | null
  /** The login shell's own name, e.g. `bash`. */
  readonly shell: string
  /** Whether an outbound TCP connection succeeded; null when the probe could not tell. */
  readonly network: boolean | null
  readonly sudo: 'without password' | 'needs a password' | 'unavailable'
  /**
   * How long the container has been running, from its own `/proc/uptime`. It dates the boot: a container is recreated
   * with the image's packages, so anything installed before its boot is gone.
   */
  readonly uptimeSeconds: number | null
  /** The tools of `CAPABILITY_TOOLS` that are on PATH. */
  readonly present: readonly string[]
  readonly absent: readonly string[]
}

/**
 * The tools Cake looks for. Not everything an agent might want — a container cannot enumerate its own usefulness — but the
 * ones a first attempt reaches for, so the reminder settles the common "is it installed" question before it is asked.
 */
export const CAPABILITY_TOOLS = [
  'git',
  'node',
  'pnpm',
  'python3',
  'pip3',
  'rg',
  'jq',
  'curl',
  'make',
  'gcc',
  'sudo',
  'apt-get',
] as const

/**
 * One command, one round trip, no dependency: the whole manifest is printed as `key=value` lines and parsed here. The
 * network check is a bash `/dev/tcp` connect with a short timeout, so it needs nothing installed either.
 */
const PROBE = [
  '. /etc/os-release 2>/dev/null; printf "os=%s\\n" "${PRETTY_NAME:-}"',
  'printf "shell=%s\\n" "$(basename "${SHELL:-sh}")"',
  'printf "uptime=%s\\n" "$(cut -d. -f1 /proc/uptime 2>/dev/null)"',
  'if command -v sudo >/dev/null 2>&1; then',
  '  if sudo -n true 2>/dev/null; then printf "sudo=nopasswd\\n"; else printf "sudo=password\\n"; fi',
  'else printf "sudo=absent\\n"; fi',
  'if command -v timeout >/dev/null 2>&1; then guard="timeout 3"; else guard=""; fi',
  'if $guard bash -c \'</dev/tcp/1.1.1.1/443\' 2>/dev/null; then printf "network=yes\\n"; else printf "network=no\\n"; fi',
  `for tool in ${CAPABILITY_TOOLS.join(' ')}; do`,
  '  if command -v "$tool" >/dev/null 2>&1; then printf "have=%s\\n" "$tool"; else printf "missing=%s\\n" "$tool"; fi',
  'done',
].join('\n')

const valueOf = (lines: readonly string[], key: string): string | undefined =>
  lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1)

/** Parse the probe's output. Exported for the test that pins the script's contract. */
export const parseCapabilities = (output: string): EnvironmentCapabilities => {
  const lines = output.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  const os = valueOf(lines, 'os')
  const sudo = valueOf(lines, 'sudo')
  const network = valueOf(lines, 'network')
  const tools = lines.flatMap((line) => {
    const match = /^(have|missing)=(.*)$/.exec(line)

    return match === null ? [] : [{ present: match[1] === 'have', tool: match[2] ?? '' }]
  })

  const uptime = valueOf(lines, 'uptime')

  return {
    os: os === undefined || os === '' ? null : os,
    uptimeSeconds: uptime === undefined || !Number.isFinite(Number(uptime)) ? null : Number(uptime),
    shell: valueOf(lines, 'shell') ?? 'sh',
    network: network === undefined ? null : network === 'yes',
    sudo: sudo === 'nopasswd' ? 'without password' : sudo === 'password' ? 'needs a password' : 'unavailable',
    present: tools.filter((entry) => entry.present).map((entry) => entry.tool),
    absent: tools.filter((entry) => !entry.present).map((entry) => entry.tool),
  }
}

/** Run the probe. A container that cannot answer is not an error: the manifest is then simply empty. */
export const readCapabilities = async (env: ExecutionEnv, context: Context): Promise<EnvironmentCapabilities> => {
  const printed: string[] = []
  const result = await env.exec(['sh', '-c', PROBE], {
    cwd: env.cwd,
    timeout: 10,
    onOutput(text) {
      printed.push(text)
    },
  }, context)
  if (!result.ok) return parseCapabilities('')

  return parseCapabilities(printed.join(''))
}

/** How long one environment's answer is trusted before the next turn asks again; a package install shows up within this. */
const CACHE_TTL_MS = 60_000

export interface CapabilityManifests {
  /** The manifest for one conversation's environment, or undefined when it has none (General, or no thread yet). */
  of(conversationId: ConversationId, context: Context): Promise<EnvironmentCapabilities | undefined>
}

export interface CapabilityManifestOptions {
  /** Resolves a conversation's environment, as `HarnessOptions.env` does; undefined means the conversation has none. */
  readonly open: (target: EnvironmentTarget, context: Context) => Promise<ExecutionEnv | undefined>
  readonly ttlMs?: number
  readonly now?: () => number
}

/**
 * Manifests for the life of the process, one per environment and refreshed on a short interval rather than per turn: a
 * probe is one exec, but a turn should not pay for it when nothing has changed.
 */
export const createCapabilityManifests = (options: CapabilityManifestOptions): CapabilityManifests => {
  const now = options.now ?? Date.now
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS
  const cached = new Map<string, { readonly at: number; readonly manifest: EnvironmentCapabilities }>()

  return {
    async of(conversationId, context) {
      const env = await options.open({ conversationId }, context)
      if (env === undefined) return undefined
      const fresh = cached.get(env.id)
      if (fresh !== undefined && now() - fresh.at < ttlMs) return fresh.manifest

      const manifest = await readCapabilities(env, context)
      cached.set(env.id, { at: now(), manifest })

      return manifest
    },
  }
}
