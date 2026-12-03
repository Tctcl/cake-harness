/**
 * The last `limit` bytes written to it, oldest first. A ring rather than a growing array because output arrives forever
 * and a session's memory has to stop somewhere.
 *
 * Two things replay from one: a terminal session's scrollback, which is a whole shell's history, and an agent shell
 * run's, which is one command's tail.
 */
export class Scrollback {
  // Typed explicitly: `Buffer.alloc` returns `Buffer<ArrayBuffer>`, and `Buffer.concat` widens to `ArrayBufferLike`.
  #buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0)

  constructor(readonly limit: number) {}

  write(chunk: Buffer): void {
    if (chunk.length >= this.limit) {
      this.#buffer = chunk.subarray(chunk.length - this.limit)

      return
    }

    const room = this.limit - this.#buffer.length
    this.#buffer =
      chunk.length <= room
        ? Buffer.concat([this.#buffer, chunk])
        : Buffer.concat([this.#buffer.subarray(chunk.length - room), chunk])
  }

  read(): Buffer {
    return this.#buffer
  }
}
