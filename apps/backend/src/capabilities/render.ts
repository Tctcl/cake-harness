import { Buffer } from 'node:buffer'

import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionResult } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import { resolveWorkspacePath } from './readonly-tools.js'
import type { ReadonlyEnvironment } from './readonly-tools.js'

/** What rendering needs beyond shelling out: the bytes, not the decoded text. */
type RenderEnvironment = ReadonlyEnvironment & Pick<ExecutionEnv, 'readBinaryFile'>

/** How much image the backend will carry into a model request. A page render is a few hundred kilobytes. */
const RENDER_LIMIT_BYTES = 4 * 1024 * 1024

/** Where a converted image is written inside the container before it is read back. */
const OUTPUT_PATH = '/tmp/cake-render.png'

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

/** An image the model already has, and the one conversion it needs first. */
type Plan =
  | { readonly kind: 'read'; readonly mimeType: string }
  | { readonly kind: 'convert'; readonly argv: (source: string, page: number) => readonly string[]; readonly package: string }

const planOf = (path: string): Plan | undefined => {
  const lower = path.toLowerCase()
  if (lower.endsWith('.png')) return { kind: 'read', mimeType: 'image/png' }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return { kind: 'read', mimeType: 'image/jpeg' }
  if (lower.endsWith('.webp')) return { kind: 'read', mimeType: 'image/webp' }
  if (lower.endsWith('.gif')) return { kind: 'read', mimeType: 'image/gif' }
  if (lower.endsWith('.svg')) {
    return { kind: 'convert', package: 'librsvg2-bin', argv: (source) => ['rsvg-convert', '-o', OUTPUT_PATH, source] }
  }
  if (lower.endsWith('.pdf')) {
    return {
      kind: 'convert',
      package: 'poppler-utils',
      // pdftoppm writes `<prefix>-<page>.png`, so the prefix is the output path without its extension.
      argv: (source, page) => ['pdftoppm', '-png', '-r', '110', '-f', String(page), '-l', String(page), source,
        OUTPUT_PATH.slice(0, -4)],
    }
  }

  return undefined
}

const failed = (message: string): ToolExecutionResult => ({
  output: [{ type: 'text', text: `render failed: ${message}` }],
  isError: true,
})

const missingConverter = (name: string, packageName: string): ToolExecutionResult =>
  failed(`${name} is not installed in the workspace container. Install it (apt-get install -y ${packageName}) and`
    + ' call render again, or convert the file with a shell command and read the image it produces.')

/**
 * A picture of an artefact, in the same turn it was made. Without this an agent reasons about coordinates it cannot see:
 * a board, a schematic, a chart and a rendered page are all things it writes and then reports on blindly.
 *
 * The tool converts inside the workspace container (the converters are the container's, not the backend's) and reads the
 * result back as bytes: a PNG streamed through the shell's text output would arrive corrupted.
 */
export const renderTool = defineTool({
  name: 'render',
  description: 'Render a workspace file to an image and look at it: PNG and JPEG are read as they are, SVG and PDF are'
    + ' converted first, with the converter installed in the container. Use it before reporting on anything visual — a'
    + ' layout, a schematic, a chart, a rendered page.',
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
      if (plan.kind === 'convert') {
        const converted = await convert(env, plan, path, input.page ?? 1, context)
        if (converted !== undefined) return converted
      }

      return await readImage(
        env,
        plan.kind === 'convert' ? OUTPUT_PATH : path,
        plan.kind === 'read' ? plan.mimeType : 'image/png',
        context,
      )
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error))
    }
  },
})

/** Run the converter. A converter that is not installed is the container's answer, and the answer is worth naming. */
const convert = async (
  env: ReadonlyEnvironment,
  plan: Extract<Plan, { kind: 'convert' }>,
  source: string,
  page: number,
  context: Parameters<typeof resolveWorkspacePath>[2],
): Promise<ToolExecutionResult | undefined> => {
  const argv = plan.argv(source, page)
  const result = await env.exec(argv, { cwd: env.cwd, timeout: 120 }, context)
  if (result.ok) return undefined

  const converter = argv[0] ?? 'the converter'
  if (result.error.code === 'spawn_error') return missingConverter(converter, plan.package)

  return failed(`${converter} could not render ${source}: ${result.error.message}`)
}

/** The image itself, as the model reads it: base64 in a content block, with one line saying what was looked at. */
const readImage = async (
  env: RenderEnvironment,
  path: string,
  mimeType: string,
  context: Parameters<typeof resolveWorkspacePath>[2],
): Promise<ToolExecutionResult> => {
  const bytes = await env.readBinaryFile(path, context)
  if (!bytes.ok) return failed(`cannot read ${path}: ${bytes.error.code}`)
  if (bytes.value.byteLength > RENDER_LIMIT_BYTES) {
    return failed(
      `${path} is ${String(Math.round(bytes.value.byteLength / 1024))}KB, over the`
      + ` ${String(RENDER_LIMIT_BYTES / 1024 / 1024)}MB render limit. Render fewer pages or a smaller image.`,
    )
  }

  return {
    output: [
      { type: 'text', text: `Rendered ${path} (${String(Math.round(bytes.value.byteLength / 1024))}KB).` },
      { type: 'image', data: Buffer.from(bytes.value).toString('base64'), mimeType },
    ],
  }
}

/** The container tools an agent can look through its own output with. */
export const createRenderExtension = () => defineExtension({ name: 'render', tools: [renderTool] })
