import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { createStateExtension } from './state.js'

const CONTEXT = BACKGROUND_CONTEXT

/** The tool the extension registers, called the way durable calls it. */
const stateTool = (written: { conversationId: number; text: string }[]) => {
  const extension = createStateExtension({
    states: {
      write: async (conversationId, text) => {
        written.push({ conversationId, text })
      },
    },
  })
  const [tool] = extension.tools ?? []
  if (tool === undefined) throw new Error('the extension registered no tool')

  return tool
}

const apiOf = (conversationId: number) => ({ conversationId }) as unknown as ToolExecutionApi

describe('the state tool', () => {
  it('pins the block for the conversation that wrote it, trimmed', async () => {
    const written: { conversationId: number; text: string }[] = []

    const result = await stateTool(written).execute({ text: '  Rail: 51 V.\n  ' }, apiOf(42), CONTEXT)

    expect(written).toEqual([{ conversationId: 42, text: 'Rail: 51 V.' }])
    expect(result).toMatchObject({ output: [{ text: expect.stringContaining('follows this conversation') }] })
  })

  it('clears the block with an empty string, and says so', async () => {
    const written: { conversationId: number; text: string }[] = []

    const result = await stateTool(written).execute({ text: '   ' }, apiOf(42), CONTEXT)

    expect(written).toEqual([{ conversationId: 42, text: '' }])
    expect(result).toMatchObject({ output: [{ text: 'The pinned state is cleared.' }] })
  })
})
