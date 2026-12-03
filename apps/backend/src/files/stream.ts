import { Buffer } from 'node:buffer'

import type { Context } from '@earendil-works/chord/context'
import type { BinaryReader } from '@earendil-works/pi-durable/env'

import { fileSystemError } from './browse.js'

/** Big enough that a round trip is amortised, small enough that one chunk is never worth buffering the whole file for. */
const CHUNK_BYTES = 256 * 1024

/**
 * A file's bytes one chunk at a time. `ExecutionEnv` has positional reads and no range response, so the chunks are the
 * stream: Fastify hands this generator to `Readable.from`, and the response pauses on backpressure by pausing the reads.
 *
 * The reader is closed by the caller's `finally`, not here: the same `OpenDownload` may never be read at all (a client
 * that disconnects first), and the close has to happen either way.
 */
export async function * fileChunks(
  reader: BinaryReader,
  size: number,
  context: Context,
): AsyncGenerator<Buffer> {
  let offset = 0

  while (offset < size) {
    // A client that went away stops the reads; the close after this is what frees the descriptor.
    if (context.abortSignal?.aborted === true) return

    const chunk = await reader.read(offset, Math.min(CHUNK_BYTES, size - offset), context)
    if (!chunk.ok) throw fileSystemError(chunk.error, 'the file')
    if (chunk.value.byteLength === 0) return

    offset += chunk.value.byteLength
    yield Buffer.from(chunk.value)
  }
}
