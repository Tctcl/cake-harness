import type { ToolRegistration } from '@earendil-works/pi-durable'

import type { HarnessTelemetry } from './emitter.js'
import { harnessEvent } from './events.js'
import { argsHash } from './redact.js'

/**
 * What a failed call is counted as. A closed vocabulary, so "which tools fail, and how" is a query rather than a reading
 * of prose: `threw` is a tool that rejected, `error` a call that returned an error result, `none` one that worked.
 */
export type ToolErrorClass = 'none' | 'error' | 'threw'

const outputBytes = (output: unknown): number =>
  output === undefined ? 0 : Buffer.byteLength(JSON.stringify(output) ?? '', 'utf8')

/**
 * One wrapper around tool execution, applied where the registry gates every tool: a tool added later is measured without
 * anybody remembering to measure it. What a call reports is its shape, never its content — the arguments become a digest,
 * the output a byte count.
 *
 * A call that parks (a `sleep`, a `wait`) has not finished: it runs `execute` again when it wakes, so the row is written by
 * the attempt that returns a result. The duration is the last attempt's, which is the one a person waited on.
 */
export const withToolCall = <Tool extends ToolRegistration>(
  tool: Tool,
  options: { readonly telemetry: HarnessTelemetry; readonly now?: (() => number) | undefined },
): Tool => {
  const now = options.now ?? Date.now

  return {
    ...tool,
    async execute(args, api, context) {
      const started = now()
      const emit = (
        outcome: 'ok' | 'error' | 'threw',
        errorClass: ToolErrorClass,
        bytesOut: number,
        truncated: boolean,
      ): void => {
        options.telemetry.emit(harnessEvent({
          kind: 'tool.call',
          conversationId: Number(api.conversationId),
          tool: tool.name,
          outcome,
          durationMs: Math.max(0, now() - started),
          bytesIn: Buffer.byteLength(JSON.stringify(args) ?? '', 'utf8'),
          bytesOut,
          payload: { argsHash: argsHash(args), errorClass, ok: outcome === 'ok', truncated },
        }))
      }

      try {
        const result = await tool.execute(args, api, context)
        // A park is not an end: the call runs again on its wake, and only that attempt has a result to report.
        if (result.kind !== undefined) return result

        const retained = api.retainedOutput()
        const failed = result.isError === true
        emit(
          failed ? 'error' : 'ok',
          failed ? 'error' : 'none',
          outputBytes(result.output === undefined ? retained.text : result.output),
          retained.truncated,
        )

        return result
      } catch (error) {
        emit('threw', 'threw', 0, false)
        // The turn still sees the failure exactly as the tool raised it; the row that says so is already queued.
        throw error
      }
    },
  }
}
