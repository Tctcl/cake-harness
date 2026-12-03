import { posix as posixPath } from 'node:path'

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv, FileInfo } from '@earendil-works/pi-durable/env'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { renderTool } from './render.js'

const CONTEXT = BACKGROUND_CONTEXT
const ROOT = '/home/dev/workspace'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])

interface ExecAnswer {
  readonly ok: boolean
  readonly code?: 'spawn_error' | 'timeout'
  readonly message?: string
}

interface FakeOptions {
  readonly bytes?: Uint8Array
  /** How a converter names its output: `rsvg-convert -o <file>` writes that file, `pdftoppm <prefix>` a page below it. */
  readonly pageName?: (prefix: string, page: string) => string
  readonly exec?: (argv: readonly string[]) => ExecAnswer
}

/** A workspace environment that answers paths the way the container does, runs converters and hands back bytes. */
const environmentOf = (options: FakeOptions = {}) => {
  const exec: string[][] = []
  const timeouts: (number | undefined)[] = []
  const listed: string[] = []
  const reads: string[] = []
  const written: string[] = []

  const env = {
    id: 'pi-env:test',
    cwd: ROOT,
    async canonicalPath(path: string) {
      return { ok: true as const, value: posixPath.resolve(ROOT, path) }
    },
    async exec(argv: readonly string[], execOptions?: { readonly timeout?: number }) {
      exec.push([...argv])
      timeouts.push(execOptions?.timeout)
      if (argv[0] === 'mkdir') return { ok: true as const, value: { exitCode: 0 } }
      const answer = options.exec?.(argv) ?? { ok: true }
      if (!answer.ok) {
        return { ok: false as const, error: { code: answer.code ?? 'unknown', message: answer.message ?? 'failed' } }
      }
      const outputAt = argv.indexOf('-o')
      if (outputAt === -1) {
        const prefix = argv[argv.length - 1] ?? ''
        const page = argv[argv.indexOf('-f') + 1] ?? '1'
        written.push((options.pageName ?? ((name, number) => `${name}-${number}.png`))(prefix, page))
      } else {
        const file = argv[outputAt + 1]
        if (file !== undefined) written.push(file)
      }

      return { ok: true as const, value: { exitCode: 0 } }
    },
    async listDir(path: string) {
      listed.push(path)
      const entries: FileInfo[] = written
        .filter((file) => posixPath.dirname(file) === path)
        .map((file) => ({ name: posixPath.basename(file), path: file, kind: 'file', size: 12, mtimeMs: 0 }))

      return { ok: true as const, value: entries }
    },
    async readBinaryFile(path: string) {
      reads.push(path)

      return { ok: true as const, value: options.bytes ?? PNG }
    },
  } as unknown as ExecutionEnv

  return { env, exec, timeouts, listed, reads, written }
}

const apiOf = (env: ExecutionEnv | undefined, callId = 'call-1') =>
  ({ env, callId }) as unknown as ToolExecutionApi

/** What a tool result carries for the model; a park carries none, so every reader tolerates a missing `output`. */
type Content = readonly { readonly type: string; readonly text?: string }[]

const textOf = (result: { readonly output?: Content | undefined }) =>
  (result.output ?? []).flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : [])).join('\n')

const imageOf = (result: { readonly output?: Content | undefined }) =>
  (result.output ?? []).find((block) => block.type === 'image')

describe('the render tool', () => {
  it('reads an image the agent already has, as an image block, and reads that one file', async () => {
    const fake = environmentOf()

    const result = await renderTool.execute({ path: 'board.png' }, apiOf(fake.env), CONTEXT)

    expect(fake.reads).toEqual([`${ROOT}/board.png`])
    expect(result.output).toMatchObject([
      { type: 'text', text: `Rendered board.png (${String(Math.round(PNG.byteLength / 1024))}KB).` },
      { type: 'image', mimeType: 'image/png', data: Buffer.from(PNG).toString('base64') },
    ])
  })

  it('converts an SVG in the container into its own directory and reads that file back', async () => {
    const fake = environmentOf()

    const result = await renderTool.execute({ path: 'board.svg' }, apiOf(fake.env), CONTEXT)

    expect(fake.exec).toEqual([
      ['mkdir', '-p', '/tmp/cake-render/call-1'],
      ['rsvg-convert', '-o', '/tmp/cake-render/call-1/page.png', `${ROOT}/board.svg`],
    ])
    // Seconds: `env.exec` multiplies this by 1000, so 120_000 here would be a day and a half.
    expect(fake.timeouts).toEqual([120, 120])
    expect(fake.reads).toEqual(['/tmp/cake-render/call-1/page.png'])
    expect(imageOf(result)).toMatchObject({ type: 'image', mimeType: 'image/png' })
  })

  it('reads the page pdftoppm actually wrote, not a name it assumed', async () => {
    const fake = environmentOf({ pageName: (prefix, page) => `${prefix}-00${page}.png` })

    const result = await renderTool.execute({ path: 'datasheet.pdf', page: 3 }, apiOf(fake.env), CONTEXT)

    expect(fake.exec[1]).toEqual([
      'pdftoppm', '-png', '-r', '110', '-f', '3', '-l', '3', `${ROOT}/datasheet.pdf`, '/tmp/cake-render/call-1/page',
    ])
    expect(fake.listed).toEqual(['/tmp/cake-render/call-1'])
    expect(fake.reads).toEqual(['/tmp/cake-render/call-1/page-003.png'])
    expect(result.isError).toBeUndefined()
  })

  it('gives two calls different output directories, so one cannot read the other picture', async () => {
    const first = environmentOf({ bytes: PNG })
    const second = environmentOf({ bytes: JPEG })

    await renderTool.execute({ path: 'board.svg' }, apiOf(first.env, 'call-1'), CONTEXT)
    await renderTool.execute({ path: 'board.svg' }, apiOf(second.env, 'call-2/nested'), CONTEXT)
    await renderTool.execute({ path: 'board.svg' }, apiOf(first.env, 'call-1/c3'), CONTEXT)

    expect(first.written).toEqual(['/tmp/cake-render/call-1/page.png', '/tmp/cake-render/call-1_c3/page.png'])
    expect(second.written).toEqual(['/tmp/cake-render/call-2_nested/page.png'])
  })

  it('says what the bytes are, not what the file is called', async () => {
    const result = await renderTool.execute({ path: 'board.png' }, apiOf(environmentOf({ bytes: JPEG }).env), CONTEXT)

    expect(imageOf(result)).toMatchObject({ type: 'image', mimeType: 'image/jpeg' })
  })

  it('refuses bytes that are not an image at all, however the file is named', async () => {
    const text = new TextEncoder().encode('this is not a picture')

    const result = await renderTool.execute({ path: 'board.png' }, apiOf(environmentOf({ bytes: text }).env), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('is not a PNG, JPEG, WebP or GIF image')
  })

  it('refuses an image over the 4 MB limit before it reaches a model request', async () => {
    const huge = new Uint8Array(4 * 1024 * 1024 + 1)

    const result = await renderTool.execute({ path: 'board.png' }, apiOf(environmentOf({ bytes: huge }).env), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('over the 4MB render limit')
    expect(imageOf(result)).toBeUndefined()
  })

  it('refuses a path that leaves the workspace', async () => {
    const fake = environmentOf()

    const result = await renderTool.execute({ path: '../../etc/shadow.png' }, apiOf(fake.env), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('Path must remain inside /home/dev/workspace')
    expect(fake.reads).toEqual([])
  })

  it('names the package when the converter is not installed', async () => {
    const env = environmentOf({
      exec: () => ({ ok: false, code: 'spawn_error', message: 'not found' }),
    }).env

    const result = await renderTool.execute({ path: 'board.svg' }, apiOf(env), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('rsvg-convert is not installed')
    expect(textOf(result)).toContain('apt-get install -y librsvg2-bin')
  })

  it('says a conversion timed out instead of calling the input broken', async () => {
    const env = environmentOf({
      exec: () => ({ ok: false, code: 'timeout', message: 'took longer than 120000 ms' }),
    }).env

    const result = await renderTool.execute({ path: 'datasheet.pdf' }, apiOf(env), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('pdftoppm did not finish rendering')
    expect(textOf(result)).toContain('120s')
  })

  it('refuses a format it cannot look at, and says which it can', async () => {
    const result = await renderTool.execute({ path: 'board.kicad_pcb' }, apiOf(environmentOf().env), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('reads images, SVG and PDF')
  })

  it('needs an environment, because the converter lives in the container', async () => {
    const result = await renderTool.execute({ path: 'board.png' }, apiOf(undefined), CONTEXT)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('no workspace environment')
  })
})
