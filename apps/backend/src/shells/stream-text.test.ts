import { describe, expect, it } from 'vitest'

import { StreamText } from './stream-text.js'

const reduced = (...chunks: readonly (string | Uint8Array)[]): string => {
  const text = new StreamText()
  for (const chunk of chunks) {
    if (typeof chunk === 'string') text.pushText(chunk)
    else text.push(chunk)
  }

  return text.read()
}

describe('StreamText', () => {
  it('leaves output with no escape in it exactly as it was written', () => {
    expect(reduced('plain\nlines\nwith no escapes\n')).toBe('plain\nlines\nwith no escapes')
    // A pipe finishes every line with a newline, and the last one is not a line of its own.
    expect(reduced('one\n')).toBe('one')
  })

  it('collapses a carriage-return progress bar to the state it finished in', () => {
    // curl's meter, and the way a bar rewrites one line: every frame is as wide as the last, so the last one wins.
    const frames = ['\r  0% [          ]', '\r 50% [#####     ]', '\r100% [##########]', '\n']

    expect(reduced(...frames)).toBe('100% [##########]')
  })

  it('collapses a spinner that erases its line with each frame', () => {
    // pnpm's spinner hides the cursor, prints one frame, returns and erases, then prints the next.
    expect(reduced('\x1b[?25l⠋', '\r\x1b[K⠙', '\r\x1b[K⠹\x1b[?25h\n')).toBe('⠹')
  })

  it('keeps only the last state of a bar that is shorter than the one before it', () => {
    expect(reduced('\r100% [##########]\r   9% [          ]')).toBe('   9% [          ]')
  })

  it('redraws lines in place when a program moves the cursor back up', () => {
    // `npm ci` writes one line per package and then rewrites the block above the cursor.
    expect(reduced('a\nb\nc\n', '\x1b[2A', '\x1b[2K', 'X\n')).toBe('a\nX')
  })

  it('drops the alternate screen and everything a full-screen program painted on it', () => {
    expect(reduced('before\n', '\x1b[?1049h', 'full screen junk\nmore junk', '\x1b[?1049l', 'after\n')).toBe('after')
  })

  it('strips colour and titles without losing the text around them', () => {
    expect(reduced('\x1b[1;32mok\x1b[0m and \x1b]0;a title\x07done\n')).toBe('ok and done')
  })

  it('drops the carriage return of a pty that turns every newline into CRLF', () => {
    expect(reduced('one\r\ntwo\r\n')).toBe('one\ntwo')
  })

  it('keeps a character whose bytes arrive in two chunks', () => {
    const bytes = new TextEncoder().encode('héllo ✓\n')
    const cut = bytes.indexOf(0xe2) + 1

    expect(reduced(bytes.slice(0, cut), bytes.slice(cut))).toBe('héllo ✓')
  })

  it('handles an escape sequence split across chunks', () => {
    expect(reduced('a\x1b', '[1;32mb\x1b[0m\n')).toBe('ab')
  })

  it('overwrites a line from the carriage return, leaving the tail the program did not rewrite', () => {
    // No erase arrived, so the rest of the line is still what was there: a bar that shrinks must erase to be believed.
    expect(reduced('abcdef\rXY\n')).toBe('XYcdef')
  })

  it('bounds a line and the number of lines it keeps', () => {
    const long = reduced('x'.repeat(10_000))
    expect(long).toHaveLength(4096)

    const many = reduced(`${Array.from({ length: 5000 }, (_, index) => `line ${String(index)}`).join('\n')}\n`)
    expect(many.split('\n')).toHaveLength(2000)
    expect(many.endsWith('line 4999')).toBe(true)
  })
})
