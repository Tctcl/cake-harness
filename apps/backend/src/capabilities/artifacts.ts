import { Buffer } from 'node:buffer'

import type { Context } from '@earendil-works/chord/context'
import { withAbortSignal } from '@earendil-works/chord/context'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'

import type { ArtifactSummary, SendArtifactInput } from '../artifacts/api.js'
import { checkArtifactSize, MAX_ARTIFACT_BYTES } from '../artifacts/artifact-kind.js'
import { resolveWorkspacePath } from './workspace-work.js'
import type { ReadonlyEnvironment } from './workspace-work.js'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

const TIMEOUT_SECONDS = 30

/** Path resolution is the other file tools' work; a send additionally reads the bytes, which only a real env can do. */
type ArtifactEnvironment = ReadonlyEnvironment & Pick<ExecutionEnv, 'readBinaryFile'>
const NAME_LIMIT = 200

/** What the tool accepts: a workspace path, or the text itself, and the name the card carries. */
interface ArtifactSendInput {
  readonly path?: string | undefined
  readonly content?: string | undefined
  readonly name: string
}

const artifactParameters = {
  type: 'object',
  properties: {
    path: {
      type: 'string',
      description: 'A file inside /home/dev/workspace to send, such as `reports/build.png`. Use this or content.',
    },
    content: {
      type: 'string',
      description: 'Text to send as the artifact instead of a file. Use this or path.',
    },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: NAME_LIMIT,
      description: 'The name the card and the download carry, such as `build.png` or `analysis.md`.',
    },
  },
  required: ['name'],
  additionalProperties: false,
} as const

const failed = (message: string) => ({
  output: [{ type: 'text' as const, text: `artifact_send failed: ${message}` }],
  isError: true,
})

const timed = (context: Context): Context =>
  withAbortSignal(AbortSignal.timeout(TIMEOUT_SECONDS * 1_000), context)

/** The bytes a call names: the workspace file it points at, or the text it carries. A path stays in the workspace. */
export const artifactBytes = async (
  input: ArtifactSendInput,
  env: ArtifactEnvironment | undefined,
  context: Context,
): Promise<Uint8Array> => {
  if (input.content !== undefined) return Buffer.from(input.content, 'utf8')
  if (input.path === undefined) throw new Error('give either a path or content to send')
  if (env === undefined) throw new Error('sending a file requires a workspace container')

  const timedContext = timed(context)
  const { path } = await resolveWorkspacePath(env, input.path, timedContext)
  const read = await env.readBinaryFile(path, timedContext)
  if (!read.ok) throw new Error(`cannot read ${input.path}: ${read.error.message}`)

  return read.value
}

const describe = (artifact: ArtifactSummary): string => {
  const size = artifact.size < 1024
    ? `${String(artifact.size)} B`
    : `${(artifact.size / 1024).toFixed(1)} KiB`

  return `Sent ${artifact.name} (${size}, ${artifact.mimeType}) to this conversation's artifacts.`
}

export interface ArtifactsExtensionOptions {
  readonly send: (input: SendArtifactInput) => Promise<ArtifactSummary>
}

/**
 * The way an agent hands a file to the person: a copy is stored with the conversation, so the card and the download keep
 * working after the workspace container is gone. The cap is the tool's own refusal, said in bytes and in MiB, because a
 * blob in Postgres is a different promise than a file on disk.
 */
export const createArtifactsExtension = (options: ArtifactsExtensionOptions) =>
  defineExtension({
    name: 'artifacts',
    tools: [
      defineTool({
        name: 'artifact_send',
        description: 'Send a file from the workspace, or a piece of text, to the conversation as an artifact: the person'
          + ' gets a card with a preview and a download, and the copy stays with the conversation. Use it for something'
          + ' they will want to look at or keep — a screenshot, a report, a chart, a patch, a log — not for every file'
          + ` you touch. At most ${String(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB; larger files are refused.`,
        parameters: artifactParameters,
        // Sending the same file twice makes two artifacts, so a recovery that reruns the call is harmless.
        replay: 'safe',
        async execute(args, api, context) {
          // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
          const input = args as ArtifactSendInput
          const typed = api as Pick<ToolExecutionApi, 'conversationId' | 'callId' | 'env'>

          try {
            const bytes = await artifactBytes(input, typed.env, context)
            // Checked here too, so the model reads the refusal as this tool's answer instead of a failed request.
            checkArtifactSize(bytes.byteLength)
            const artifact = await options.send({
              conversationId: Number(typed.conversationId),
              callId: typed.callId,
              name: input.name,
              bytes,
            })

            return { output: [{ type: 'text' as const, text: describe(artifact) }] }
          } catch (error) {
            return failed(error instanceof Error ? error.message : String(error))
          }
        },
      }),
    ],
  })
