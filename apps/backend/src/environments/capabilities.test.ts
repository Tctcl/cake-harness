import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import type { ConversationId } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import {
  CAPABILITY_TOOLS,
  createCapabilityManifests,
  parseCapabilities,
  readCapabilities,
} from './capabilities.js'

const CONTEXT = BACKGROUND_CONTEXT
const CONVERSATION = 7 as ConversationId

/** What the probe prints on an ordinary workspace container, with two tools missing. */
const ordinaryProbe = [
  'os=Debian GNU/Linux 12 (bookworm)',
  'shell=bash',
  'uptime=3400',
  'sudo=nopasswd',
  'network=yes',
  ...CAPABILITY_TOOLS.map((tool) =>
    tool === 'apt-get' || tool === 'gcc' ? `missing=${tool}` : `have=${tool}`),
].join('\n')

/** An environment that answers `exec` with one scripted output, and records how often it was asked. */
const environmentOf = (output: string): ExecutionEnv & { readonly calls: () => number } => {
  let calls = 0
  const env = {
    id: 'pi-env:environment',
    cwd: '/home/dev/workspace',
    calls: () => calls,
    async exec(_command: unknown, options: { onOutput?: (text: string) => void }) {
      calls += 1
      options.onOutput?.(output)

      return { ok: true as const, value: { exitCode: 0 } }
    },
  }

  return env as unknown as ExecutionEnv & { readonly calls: () => number }
}

describe('parseCapabilities', () => {
  it('reads the container’s own answer', () => {
    const manifest = parseCapabilities(ordinaryProbe)

    expect(manifest.os).toBe('Debian GNU/Linux 12 (bookworm)')
    expect(manifest.shell).toBe('bash')
    expect(manifest.sudo).toBe('without password')
    expect(manifest.uptimeSeconds).toBe(3_400)
    expect(manifest.network).toBe(true)
    expect(manifest.present).toContain('git')
    // The probe lists the tools in `CAPABILITY_TOOLS` order: the gap is the same list, not a sorted one.
    expect(manifest.absent).toEqual(['gcc', 'apt-get'])
  })

  it('says what it does not know instead of guessing', () => {
    const manifest = parseCapabilities('')

    expect(manifest).toEqual({
      os: null,
      shell: 'sh',
      network: null,
      sudo: 'unavailable',
      uptimeSeconds: null,
      present: [],
      absent: [],
    })
  })

  it('tells a password-protected sudo apart from an absent one', () => {
    expect(parseCapabilities('sudo=password').sudo).toBe('needs a password')
    expect(parseCapabilities('sudo=absent').sudo).toBe('unavailable')
  })
})

describe('readCapabilities', () => {
  it('asks the environment once and parses what it prints', async () => {
    const env = environmentOf(ordinaryProbe)

    const manifest = await readCapabilities(env, CONTEXT)

    expect(manifest.network).toBe(true)
    expect(env.calls()).toBe(1)
  })

  it('reports an empty manifest when the container cannot run the probe', async () => {
    const env = {
      id: 'pi-env:environment',
      cwd: '/home/dev/workspace',
      async exec() {
        return { ok: false as const, error: { code: 'spawn_error', message: 'no shell' } }
      },
    } as unknown as ExecutionEnv

    await expect(readCapabilities(env, CONTEXT)).resolves.toMatchObject({ os: null, present: [] })
  })
})

describe('createCapabilityManifests', () => {
  it('probing once per environment inside the window, and again after it', async () => {
    const env = environmentOf(ordinaryProbe)
    let clock = 0
    const manifests = createCapabilityManifests({
      open: async () => env,
      ttlMs: 1_000,
      now: () => clock,
    })

    await manifests.of(CONVERSATION, CONTEXT)
    clock = 500
    await manifests.of(CONVERSATION, CONTEXT)
    expect(env.calls()).toBe(1)

    clock = 1_500
    await manifests.of(CONVERSATION, CONTEXT)
    expect(env.calls()).toBe(2)
  })

  it('has no manifest for a conversation without an environment', async () => {
    const manifests = createCapabilityManifests({ open: async () => undefined })

    await expect(manifests.of(CONVERSATION, CONTEXT)).resolves.toBeUndefined()
  })
})
