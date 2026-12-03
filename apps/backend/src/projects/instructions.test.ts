import { describe, expect, it } from 'vitest'

import {
  CAKE_INSTRUCTION_PATH,
  INSTRUCTION_FILE_LIMIT_BYTES,
  INSTRUCTION_TOTAL_LIMIT_BYTES,
  instructionDirectories,
  readInstructions,
  renderInstructionSection,
} from './instructions.js'
import type { InstructionEnvironment } from './instructions.js'

const ROOT = '/home/dev/workspace/chord-postgres'

/** A container that holds a fixed set of files: enough for the caps, the order and the fallback, and no daemon. */
const fakeEnv = (files: Readonly<Record<string, string>>): InstructionEnvironment => {
  const bytesOf = (path: string): string | undefined => files[path]
  const info = (path: string) => {
    const content = bytesOf(path)

    return content === undefined
      ? { ok: false as const, error: { code: 'not_found', message: 'missing', name: 'FileError' } }
      : {
          ok: true as const,
          value: {
            name: path.slice(path.lastIndexOf('/') + 1),
            path,
            kind: 'file' as const,
            size: Buffer.byteLength(content),
            mtimeMs: 0,
          },
        }
  }

  return {
    fileInfo: async (path: string) => info(path),
    openBinaryReader: async (path: string) => {
      const content = bytesOf(path)
      if (content === undefined) {
        return { ok: false as const, error: { code: 'not_found', message: 'missing', name: 'FileError' } }
      }
      const data = Buffer.from(content)

      return {
        ok: true as const,
        value: {
          info: async () => info(path),
          read: async (offset: number, length: number) => ({
            ok: true as const,
            value: new Uint8Array(data.subarray(offset, offset + length)),
          }),
          scanLines: async () => ({ ok: false as const, error: { code: 'not_supported', message: '', name: 'FileError' } }),
          close: async () => undefined,
        },
      }
    },
  } as unknown as InstructionEnvironment
}

describe('readInstructions', () => {
  it('reads AGENTS.md and .cake/instructions.md from the folder, root first', async () => {
    const env = fakeEnv({
      [`${ROOT}/AGENTS.md`]: 'Use pnpm.',
      [`${ROOT}/${CAKE_INSTRUCTION_PATH}`]: 'Prefer small commits.',
    })
    const read = await readInstructions(env, [ROOT])

    expect(read.files.map((file) => file.path)).toEqual([`${ROOT}/AGENTS.md`, `${ROOT}/${CAKE_INSTRUCTION_PATH}`])
    expect(read.section).toContain('Use pnpm.')
    expect(read.section).toContain('Prefer small commits.')
    expect(read.truncated).toBe(false)
  })

  it('reads CLAUDE.md only when the folder has no AGENTS.md', async () => {
    const both = fakeEnv({ [`${ROOT}/AGENTS.md`]: 'agents', [`${ROOT}/CLAUDE.md`]: 'claude' })
    expect((await readInstructions(both, [ROOT])).files.map((file) => file.path)).toEqual([`${ROOT}/AGENTS.md`])

    const fallback = fakeEnv({ [`${ROOT}/CLAUDE.md`]: 'claude' })
    expect((await readInstructions(fallback, [ROOT])).files.map((file) => file.path)).toEqual([`${ROOT}/CLAUDE.md`])
  })

  it('appends the area files after the root ones, so the nearer rule wins the argument', async () => {
    const area = `${ROOT}/apps/backend`
    const env = fakeEnv({
      [`${ROOT}/AGENTS.md`]: 'root rules',
      [`${area}/AGENTS.md`]: 'area rules',
    })
    const read = await readInstructions(env, instructionDirectories(ROOT, 'apps/backend'))

    expect(read.files.map((file) => file.path)).toEqual([`${ROOT}/AGENTS.md`, `${area}/AGENTS.md`])
    expect(read.section?.indexOf('root rules')).toBeLessThan(read.section?.indexOf('area rules') ?? -1)
  })

  it('cuts one file at the per-file cap and says so', async () => {
    const env = fakeEnv({ [`${ROOT}/AGENTS.md`]: 'x'.repeat(INSTRUCTION_FILE_LIMIT_BYTES + 5) })
    const read = await readInstructions(env, [ROOT])

    expect(read.truncated).toBe(true)
    expect(read.files[0]?.truncated).toBe(true)
    expect(Buffer.byteLength(read.files[0]?.text ?? '')).toBe(INSTRUCTION_FILE_LIMIT_BYTES)
    expect(read.section).toContain(`cut at ${String(INSTRUCTION_FILE_LIMIT_BYTES / 1024)} KiB`)
  })

  it('stops at the total budget, so a root and an area file cannot both spend the whole of it', async () => {
    const area = `${ROOT}/apps/backend`
    const env = fakeEnv({
      [`${ROOT}/AGENTS.md`]: 'a'.repeat(INSTRUCTION_FILE_LIMIT_BYTES),
      [`${area}/AGENTS.md`]: 'b'.repeat(INSTRUCTION_FILE_LIMIT_BYTES),
    })
    const read = await readInstructions(env, [ROOT, area])

    expect(read.files).toHaveLength(1)
    expect(Buffer.byteLength(read.files[0]?.text ?? '')).toBe(INSTRUCTION_TOTAL_LIMIT_BYTES)
  })

  it('answers nothing when the folder has nothing to read', async () => {
    const read = await readInstructions(fakeEnv({}), [ROOT])

    expect(read.files).toEqual([])
    expect(read.section).toBeUndefined()
    expect(read.truncated).toBe(false)
  })

  it('is unchanged when the files are, which is what keeps the reminder digest stable', async () => {
    const env = fakeEnv({ [`${ROOT}/AGENTS.md`]: 'Use pnpm.' })
    const first = await readInstructions(env, [ROOT])
    const second = await readInstructions(env, [ROOT])

    expect(second.section).toBe(first.section)
  })
})

describe('instructionDirectories', () => {
  it('names the root, then the area, and only the root when there is no area', () => {
    expect(instructionDirectories(ROOT, 'apps/backend')).toEqual([ROOT, `${ROOT}/apps/backend`])
    expect(instructionDirectories(ROOT, '')).toEqual([ROOT])
    expect(instructionDirectories(ROOT, undefined)).toEqual([ROOT])
  })

  it('ignores an area path that escapes the project', () => {
    expect(instructionDirectories(ROOT, '../elsewhere')).toEqual([ROOT])
  })
})

describe('renderInstructionSection', () => {
  it('names every file, so a rule can be traced to the file that states it', () => {
    const section = renderInstructionSection([
      { path: `${ROOT}/AGENTS.md`, text: 'Use pnpm.', truncated: false },
      { path: `${ROOT}/.cake/instructions.md`, text: 'Be brief.', truncated: true },
    ])

    expect(section).toContain(`--- ${ROOT}/AGENTS.md`)
    expect(section).toContain(`--- ${ROOT}/.cake/instructions.md (truncated)`)
    expect(section).toContain('Read the file itself for the rest.')
  })
})
