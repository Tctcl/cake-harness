import { ToolTask, defineExtension, hook } from '@earendil-works/pi-durable'
import type { ToolExecutionResult } from '@earendil-works/pi-durable'

import { RESULT_LIMITS_EXTENSION } from '../agents/tool-selection.js'

/**
 * A result shorter than this is left exactly as the tool wrote it: most are, and rewriting them would only be a way to
 * introduce a difference between what the tool produced and what the model reads.
 */
const SMALL_RESULT_BYTES = 8 * 1024

/** How much of a long result survives: the head and the tail, where a command states what it did and how it failed. */
const KEPT_LINES = 120

/** A run of identical consecutive lines is worth one line and a count from here on. */
const REPEAT_THRESHOLD = 3

const bytesOf = (text: string): number => Buffer.byteLength(text)

/**
 * Collapse runs of identical consecutive lines. A noisy build or a library warning repeated six thousand times says one
 * thing, and the model pays for all six thousand.
 */
export const collapseRepeats = (text: string, threshold = REPEAT_THRESHOLD): string => {
  const lines = text.split('\n')
  const kept: string[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''
    let run = 1
    while (lines[index + run] === line) run += 1
    if (run >= threshold && line !== '') {
      kept.push(`${line}  [${String(run)} identical lines]`)
      index += run
      continue
    }
    kept.push(line)
    index += 1
  }

  return kept.join('\n')
}

/** Keep the head and the tail of a long result, and say how much of the middle went. */
export const elideMiddle = (text: string, keep = KEPT_LINES): string => {
  const lines = text.split('\n')
  if (lines.length <= keep * 2) return text
  const head = lines.slice(0, keep)
  const tail = lines.slice(-keep)
  const omitted = lines.length - head.length - tail.length

  return [...head, `[... ${String(omitted)} lines elided ...]`, ...tail].join('\n')
}

/** What the model reads instead of the tool's full text. */
export const boundResult = (text: string): string => elideMiddle(collapseRepeats(text))

/**
 * Bound what a tool result puts in the model's context, before it is committed. The display clip Cake already has is a
 * view; this is the context, and a repeated warning costs a token every time it appears.
 *
 * Only one text block, and only a tool that declared no structured output: a program reading the result gets exactly what
 * the tool produced, so eliding here cannot make a nested call disagree with itself.
 *
 * It shares `afterTool` on `ToolTask` with durable's `fit-images` hook, which fits a result's images to the model's limits
 * and records what it changed as a diagnostic. Hooks run in the conversation's extension order, and this extension is
 * selected first (`tool-selection.ts`), but the order cannot decide an outcome: the two filters are disjoint — this one
 * rewrites a result that is exactly one text block, `fit-images` only a result carrying an image, which is a different
 * result — so neither sees something the other would have changed. Cake does not install `fit-images`; the note is here so
 * that whoever adds it does not have to rediscover that.
 */
export const createResultLimitsExtension = () =>
  defineExtension({
    name: RESULT_LIMITS_EXTENSION,
    hooks: [
      hook(ToolTask, {
        afterTool(_call, result): ToolExecutionResult | undefined {
          if (result.structuredOutput !== undefined) return undefined
          const [block, ...rest] = result.output ?? []
          if (block === undefined || rest.length > 0 || block.type !== 'text') return undefined
          if (bytesOf(block.text) <= SMALL_RESULT_BYTES) return undefined

          const bounded = boundResult(block.text)
          if (bounded === block.text) return undefined

          return { ...result, output: [{ type: 'text', text: bounded }] }
        },
      }),
    ],
  })
