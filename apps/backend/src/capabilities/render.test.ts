import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { renderTool } from './render.js'

const CONTEXT = BACKGROUND_CONTEXT
const ROOT = '/home/dev/workspace'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface Recorded {
  readonly argv: readonly string[]
}

/** A workspace environment that answers paths, runs scripted commands and hands back bytes. */
const environmentOf = (options: {
  readonly exec?: (argv: readonly string[]) => { ok: true } | { ok: false; code: 'spawn_error' | 'timeout'; message: string }
  readonly bytes?: Uint8Array
  readonly recorded?: Recorded[]
} = {}): ExecutionEnv => ({
  id: 'pi-env:test',
  cwd: ROOT,
  async canonicalPath(path: string) {
    return { ok: true as const, value: path.startsWith('/') ? path : `${ROOT}/${path}` }
  },
  async exec(argv: readonly string[]) {
    options.recorded?.push({ argv })
    const answer = options.exec?.(argv) ?? { ok: true as const }

    return answer.ok
      ? { ok: true as const, value: { exitCode: 0 } }
      : { ok: false as const, error: { code: answer.code, message: answer.message } }
  },
  async readBinaryFile() {
    return { ok: true as const, value: options.bytes ?? PNG }
  },
} as unknown as ExecutionEnv)

const apiOf = (env: ExecutionEnv | undefined) => ({ env }) as unknown as ToolExecutionApi

const textOf = (result: { output?: readonly { type: string; text?: string }[] }) =>
  (result.output ?? []).flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : [])).join('\n')

describe('the render tool', () => {
  it('reads an image the agent already has, as an image block', async () => {
    const result = await renderTool.execute({ path: 'board.png' }, apiOf(environmentOf()), CONTEXT)

    expect(result.output).toMatchObject([
      { type: 'text', text: expect.stringContaining('Rendered') },
      { type: 'image', mimeType: 'image/png', data: Buffer.from(PNG).toString('base64') },
    ])
  })

  it('converts an SVG in the container and reads the PNG back', async () => {
    const recorded: Recorded[] = []
    const env = environmentOf({ recorded })

    const result = await renderTool.execute({ path: 'board.svg' }, apiOf(env), CONTEXT)

    expect(recorded[0]?.argv).toEqual(['rsvg-convert', '-o', '/tmp/cake-render.png', `${ROOT}/board.svg`])
    expect(result.output?.[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
  })

  it('renders one page of a PDF', async () => {
    const recorded: Recorded[] = []

    await renderTool.execute({ path: 'datasheet.pdf', page: 3 }, apiOf(environmentOf({ recorded })), CONTEXT)

    expect(recorded[0]?.argv).toEqual([
      'pdftoppm', '-png', '-r', '110', '-f', '3', '-l', '3', `${ROOT}/datasheet.pdf`, '/tmp/cake-render',
    ])
  })

  it('names the package when the converter is not installed', async () => {
    const env = environmentOf({ exec: () => ({ ok: false, code: 'spawn_error', message: 'not found' }) })

    const result = await renderTool.execute({ path: 'board.svg' }, apiOf(env), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('rsvg-convert is not installed')
    expect(textOf(result)).toContain('apt-get install -y librsvg2-bin')
  })

  it('refuses a format it cannot look at, and says which it can', async () => {
    const result = await renderTool.execute({ path: 'board.kicad_pcb' }, apiOf(environmentOf()), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('reads images, SVG and PDF')
  })

  it('needs an environment, because the converter lives in the container', async () => {
    const result = await renderTool.execute({ path: 'board.png' }, apiOf(undefined), CONTEXT)

    expect(textOf(result)).toContain('no workspace environment')
  })
})
