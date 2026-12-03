import { Buffer } from 'node:buffer'

import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionResult } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import { resolveWorkspacePath } from './workspace-work.js'
import type { ReadonlyEnvironment } from './workspace-work.js'

/** What rendering needs beyond shelling out: the bytes, not the decoded text. */
type RenderEnvironment = ReadonlyEnvironment & Pick<ExecutionEnv, 'readBinaryFile'>

/** How much image the backend will carry into a model request. A page render is a few hundred kilobytes. */
const RENDER_LIMIT_BYTES = 4 * 1024 * 1024

/** Converters run on a whole page, and `pdftoppm` is slow on a dense one; the shell's own default is 30 seconds. */
const CONVERT_TIMEOUT_SECONDS = 120

/**
 * Where converted images are written inside the container, one directory per call. A fixed file name would be shared by
 * every caller in the workspace — another agent, a code mode script, a terminal — and two renders would read each
 * other's picture.
 */
const OUTPUT_ROOT = '/tmp/cake-render'

export interface RenderInput {
  readonly path: string
  /** For a PDF: which page to look at, from 1. */
  readonly page?: number | undefined
}

const renderParameters = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'A file inside the workspace: an image, an SVG or a PDF' },
    page: { type: 'integer', minimum: 1, description: 'For a PDF: the page to render, from 1. Default 1.' },
  },
  required: ['path'],
  additionalProperties: false,
} as const

/** The magic bytes that identify an image the model accepts, whatever the file is called. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const
const GIF_MAGIC = [0x47, 0x49, 0x46, 0x38] as const
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const

const startsWith = (bytes: Uint8Array, magic: readonly number[]): boolean =>
  magic.every((byte, index) => bytes[index] === byte)

/**
 * What the bytes are, not what the name says: a `board.png` that a tool exported as JPEG is an ordinary mistake, and a
 * provider rejects the wrong label or reads the image as garbage.
 */
export const sniffImage = (bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | undefined => {
  if (startsWith(bytes, PNG_MAGIC)) return 'image/png'
  if (startsWith(bytes, JPEG_MAGIC)) return 'image/jpeg'
  if (startsWith(bytes, GIF_MAGIC)) return 'image/gif'
  // WebP is a RIFF container, so the format name sits four bytes after the header, past the file's length.
  if (startsWith(bytes, RIFF_MAGIC) && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'

  return undefined
}

/** How a file becomes the bytes to look at: as it is, or through the one converter its format needs. */
type Plan =
  | { readonly kind: 'read' }
  | {
    readonly kind: 'convert'
    readonly package: string
    /** `pdftoppm` names its output `<prefix>-<page>.png`, padded to the document's page count, so only the prefix is ours. */
    readonly argv: (source: string, page: number, output: string) => readonly string[]
  }

const planOf = (path: string): Plan | undefined => {
  const lower = path.toLowerCase()
  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp')
    || lower.endsWith('.gif')) {
    return { kind: 'read' }
  }
  if (lower.endsWith('.svg')) {
    return {
      kind: 'convert',
      package: 'librsvg2-bin',
      argv: (source, _page, output) => ['rsvg-convert', '-o', `${output}/page.png`, source],
    }
  }
  if (lower.endsWith('.pdf')) {
    return {
      kind: 'convert',
      package: 'poppler-utils',
      argv: (source, page, output) => [
        'pdftoppm', '-png', '-r', '110', '-f', String(page), '-l', String(page), source, `${output}/page`,
      ],
    }
  }

  return undefined
}

const failed = (message: string): ToolExecutionResult => ({
  output: [{ type: 'text', text: `render failed: ${message}` }],
  isError: true,
})

/**
 * A picture of an artefact, in the same turn it was made. Without this an agent reasons about coordinates it cannot see:
 * a board, a schematic, a chart and a rendered page are all things it writes and then reports on blindly.
 *
 * The tool converts inside the workspace container (the converters are the container's, not the backend's) and reads the
 * result back as bytes: a PNG streamed through the shell's text output would arrive corrupted.
 */
export const renderTool = defineTool({
  name: 'render',
  description: 'Look at a workspace file: PNG, JPEG, WebP and GIF are read as they are, SVG and PDF are converted first'
    + ' with the converter installed in the container, and a PDF takes `page` (from 1). Use it before reporting on'
    + ' anything visual — a layout, a schematic, a chart, a rendered page.',
  parameters: renderParameters,
  replay: 'safe',
  async execute(args, api, context) {
    const input = args as RenderInput
    if (api.env === undefined) return failed('this conversation has no workspace environment')
    const plan = planOf(input.path)
    if (plan === undefined) {
      return failed(`${input.path} is not something render can look at. It reads images, SVG and PDF; convert another`
        + ' format with a shell command first.')
    }

    try {
      const env: RenderEnvironment = api.env
      const { path } = await resolveWorkspacePath(env, input.path, context)
      const image = plan.kind === 'convert'
        ? await convert(env, plan, path, input.page ?? 1, api.callId, context)
        : path

      return await readImage(env, image, input.path, context)
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error))
    }
  },
})

/** The directory this call converts into. A nested call's id carries a slash, which a path may not. */
const outputDirOf = (callId: string): string => `${OUTPUT_ROOT}/${callId.replace(/[^A-Za-z0-9._-]/g, '_')}`

/**
 * Run the converter and find what it wrote. A converter that is not installed is the container's answer, and the answer
 * names the package worth installing.
 */
const convert = async (
  env: ReadonlyEnvironment,
  plan: Extract<Plan, { kind: 'convert' }>,
  source: string,
  page: number,
  callId: string,
  context: Parameters<typeof resolveWorkspacePath>[2],
): Promise<string> => {
  const output = outputDirOf(callId)
  // Neither converter creates its output directory, and argv (not a shell) keeps a workspace path with a space intact.
  const prepared = await env.exec(['mkdir', '-p', output], { cwd: env.cwd, timeout: CONVERT_TIMEOUT_SECONDS }, context)
  if (!prepared.ok) throw new Error(`cannot create ${output}: ${prepared.error.message}`)

  const argv = plan.argv(source, page, output)
  const [converter = 'the converter'] = argv
  const result = await env.exec(argv, { cwd: env.cwd, timeout: CONVERT_TIMEOUT_SECONDS }, context)
  if (!result.ok) {
    if (result.error.code === 'spawn_error') {
      throw new Error(`${converter} is not installed in the workspace container. Install it (apt-get install -y`
        + ` ${plan.package}) and call render again, or convert the file with a shell command and read the image it`
        + ' produces.')
    }
    if (result.error.code === 'timeout') {
      throw new Error(`${converter} did not finish rendering ${source} in ${String(CONVERT_TIMEOUT_SECONDS)}s.`)
    }
    throw new Error(`${converter} could not render ${source}: ${result.error.message}`)
  }

  const listing = await env.listDir(output, context)
  if (!listing.ok) throw new Error(`cannot read ${output} after the conversion: ${listing.error.code}`)
  const images = listing.value.filter((entry) => entry.kind === 'file' && entry.name.toLowerCase().endsWith('.png'))
  const [only] = images
  if (only === undefined || images.length > 1) {
    throw new Error(`${converter} wrote ${String(images.length)} images to ${output}; expected exactly one.`)
  }

  return only.path
}

/** The image itself, as the model reads it: base64 in a content block, with one line saying what was looked at. */
const readImage = async (
  env: RenderEnvironment,
  path: string,
  label: string,
  context: Parameters<typeof resolveWorkspacePath>[2],
): Promise<ToolExecutionResult> => {
  const bytes = await env.readBinaryFile(path, context)
  if (!bytes.ok) throw new Error(`cannot read ${path}: ${bytes.error.code}`)
  const size = bytes.value.byteLength
  if (size > RENDER_LIMIT_BYTES) {
    throw new Error(
      `${path} is ${String(Math.round(size / 1024))}KB, over the ${String(RENDER_LIMIT_BYTES / 1024 / 1024)}MB render`
      + ' limit. Render fewer pages or a smaller image.',
    )
  }

  const mimeType = sniffImage(bytes.value)
  if (mimeType === undefined) {
    throw new Error(`${path} is not a PNG, JPEG, WebP or GIF image. Convert it to one with a shell command first.`)
  }

  return {
    output: [
      { type: 'text', text: `Rendered ${label} (${String(Math.round(size / 1024))}KB).` },
      { type: 'image', data: Buffer.from(bytes.value).toString('base64'), mimeType },
    ],
  }
}

/** The container tools an agent can look through its own output with. */
export const createRenderExtension = () => defineExtension({ name: 'render', tools: [renderTool] })
