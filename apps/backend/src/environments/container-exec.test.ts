import { PassThrough } from 'node:stream'

import type Docker from 'dockerode'
import { describe, expect, it, vi } from 'vitest'

import { execInContainer } from './container-exec.js'

/**
 * A Docker stand-in whose exec is driven by `inspected`: the exec list is the only thing these cases need, and the
 * real daemon is exactly what a deadline must survive.
 */
const dockerOf = (inspected: () => Promise<{ Running: boolean; ExitCode?: number }>) => {
  const transport = new PassThrough()
  const exec = {
    start: async () => transport,
    inspect: vi.fn(inspected),
  }
  const demux = vi.fn((stream: NodeJS.ReadableStream) => {
    // Docker's non-TTY frames carry the command's output; a clean close is all this fake has to offer.
    stream.once('end', () => undefined)
  })
  const docker = {
    getContainer: (id: string) => ({
      exec: async () => {
        expect(id).toBe('container-1')

        return exec
      },
    }),
    modem: { demuxStream: demux },
  } as unknown as Docker

  return { docker, inspect: exec.inspect }
}

describe('execInContainer', () => {
  it('gives up on an exec the daemon never reports as finished', async () => {
    const { docker, inspect } = dockerOf(async () => ({ Running: true }))

    await expect(
      execInContainer(docker, 'container-1', ['sleep', '600'], undefined, 60),
    ).rejects.toThrow('did not report an exit within 0 s')
    expect(inspect.mock.calls.length).toBeGreaterThan(1)
  })

  it('waits for an exec that is slow but finishes', async () => {
    let polls = 0
    const { docker } = dockerOf(async () => {
      polls += 1

      return polls < 3 ? { Running: true } : { Running: false, ExitCode: 0 }
    })

    await expect(execInContainer(docker, 'container-1', ['true'], undefined, 5000)).resolves.toEqual({
      exitCode: 0,
      stdout: '',
      stderr: '',
    })
  })
})
