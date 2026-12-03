import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import type { ArtifactSummary, SendArtifactInput } from '../artifacts/api.js'
import { MAX_ARTIFACT_BYTES } from '../artifacts/artifact-kind.js'
import type { ReadonlyEnvironment } from './workspace-work.js'
import { artifactBytes, createArtifactsExtension } from './artifacts.js'

const CONTEXT = {} as Context

const summaryOf = (input: SendArtifactInput): ArtifactSummary => ({
  id: 'artifact-1',
  name: input.name,
  mimeType: 'text/plain',
  kind: 'text',
  size: input.bytes.byteLength,
  callId: input.callId,
  createdBy: 'agent',
  createdAt: '2026-01-01T00:00:00.000Z',
})

/** An environment whose workspace root is `/home/dev/workspace`, like the container's. */
const envOf = (files: Readonly<Record<string, Uint8Array>>): ReadonlyEnvironment & { readBinaryFile: unknown } => ({
  cwd: '/home/dev/workspace',
  canonicalPath: async (target: string) => ({ ok: true as const, value: target }),
  listDir: async () => ({ ok: true as const, value: [] }),
  exec: async () => ({ ok: true as const, value: { exitCode: 0, output: '' } }),
  readBinaryFile: async (target: string) => {
    const found = files[target]
    if (found === undefined) {
      return { ok: false as const, error: { code: 'not_found' as const, message: `${target} does not exist` } }
    }

    return { ok: true as const, value: found }
  },
}) as unknown as ReadonlyEnvironment & { readBinaryFile: unknown }

const toolOf = (sent: SendArtifactInput[] = []) => {
  const extension = createArtifactsExtension({
    send: async (input) => {
      sent.push(input)

      return summaryOf(input)
    },
  })
  const tool = extension.tools?.[0]
  if (tool === undefined) throw new Error('the extension installs no tool')

  return { tool, sent }
}

const apiOf = (env: ReadonlyEnvironment | undefined): ToolExecutionApi =>
  ({ conversationId: 41, callId: 'call-7', env }) as unknown as ToolExecutionApi

/** The tool answers a result, never a park; the union its signature allows is narrowed here rather than cast. */
const outputOf = (result: unknown): { readonly text: string; readonly isError: boolean } => {
  if (typeof result !== 'object' || result === null) return { text: '', isError: false }
  const { output, isError } = result as ToolExecutionResult
  const [block] = output ?? []
  const text = block !== undefined && 'text' in block ? block.text : ''

  return { text, isError: isError === true }
}

describe('artifact_send', () => {
  it('sends inline text and answers what the card will show', async () => {
    const { tool, sent } = toolOf()

    const result = outputOf(
      await tool.execute({ name: 'notes.md', content: '# Heading\n\nBody.' }, apiOf(undefined), CONTEXT),
    )

    expect(result.isError).toBe(false)
    expect(result.text).toContain('notes.md')
    expect(sent[0]).toMatchObject({ conversationId: 41, callId: 'call-7', name: 'notes.md' })
    expect(new TextDecoder().decode(sent[0]?.bytes)).toBe('# Heading\n\nBody.')
  })

  it('reads a workspace path through the environment', async () => {
    const { tool, sent } = toolOf()
    const bytes = new TextEncoder().encode('build output')
    const env = envOf({ '/home/dev/workspace/reports/build.log': bytes })

    const result = outputOf(
      await tool.execute({ name: 'build.log', path: '/home/dev/workspace/reports/build.log' }, apiOf(env), CONTEXT),
    )

    expect(result.isError).toBe(false)
    expect(Array.from(sent[0]?.bytes ?? [])).toEqual(Array.from(bytes))
  })

  it('refuses a path outside the workspace, and a file that is not there', async () => {
    const { tool, sent } = toolOf()
    const env = envOf({})

    const outside = outputOf(
      await tool.execute({ name: 'passwd', path: '/etc/passwd' }, apiOf(env), CONTEXT),
    )
    const missing = outputOf(
      await tool.execute({ name: 'nothing.txt', path: '/home/dev/workspace/nothing.txt' }, apiOf(env), CONTEXT),
    )

    // `/etc/passwd` canonicalises to a path outside the workspace root, which the shared resolver refuses.
    expect(outside.isError).toBe(true)
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('does not exist')
    expect(sent).toHaveLength(0)
  })

  it('refuses a file over the cap with the limit and the size in the message', async () => {
    const { tool, sent } = toolOf()
    const env = envOf({ '/home/dev/workspace/big.bin': new Uint8Array(MAX_ARTIFACT_BYTES + 1) })

    const result = outputOf(
      await tool.execute({ name: 'big.bin', path: '/home/dev/workspace/big.bin' }, apiOf(env), CONTEXT),
    )

    expect(result.isError).toBe(true)
    expect(result.text).toContain('25 MiB')
    expect(sent).toHaveLength(0)
  })

  it('asks for a path or content, and for an environment when it reads a file', async () => {
    const { tool } = toolOf()

    const neither = outputOf(await tool.execute({ name: 'nothing.txt' }, apiOf(undefined), CONTEXT))
    const noEnv = outputOf(
      await tool.execute({ name: 'a.txt', path: '/home/dev/workspace/a.txt' }, apiOf(undefined), CONTEXT),
    )

    expect(neither.isError).toBe(true)
    expect(neither.text).toContain('path or content')
    expect(noEnv.isError).toBe(true)
    expect(noEnv.text).toContain('workspace container')
  })

  it('is a safe replay: sending twice makes a second artifact, never a broken state', async () => {
    const { tool } = toolOf()

    expect(tool.replay).toBe('safe')
  })
})

describe('artifactBytes', () => {
  it('takes the inline text as UTF-8 without touching an environment', async () => {
    const bytes = await artifactBytes({ name: 'a.txt', content: 'héllo' }, undefined, CONTEXT)

    expect(new TextDecoder().decode(bytes)).toBe('héllo')
  })
})
