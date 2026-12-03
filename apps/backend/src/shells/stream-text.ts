/**
 * A terminal's byte stream turned into the text the model reads.
 *
 * Nothing about a command's output has to be terminal-shaped to be useful, but a great deal of it is: a progress bar
 * rewrites one line thirty times, a spinner redraws it every tenth of a second, and a full-screen program writes the
 * whole screen with cursor addressing. Feeding that to the model spends tokens on frames that were superseded before
 * they were read, so this reducer answers what the screen showed at the end instead of what the program wrote on the
 * way there.
 *
 * It is deliberately not an emulator: there is no screen, no scrolling region and no wide-character handling, because
 * the one caller wants a transcript's worth of text and not a faithful repaint. It tracks a line and a cursor within
 * it, which is all a progress bar and an in-place multi-line redraw need. The upgrade path, if fidelity ever fails, is
 * `@xterm/headless` — the same vendor family as the emulator in the tab — and not a fourth dialect of escape codes.
 */

/** A line longer than this is cut: no command needs a 4 KB line read back to it, and an append loop must be bounded. */
const MAX_LINE_CHARS = 4096

/** Lines kept before the oldest are dropped; the job's own bound keeps the last 400, so this is slack above it. */
const MAX_LINES = 2000

type State = 'text' | 'escape' | 'escape-skip' | 'csi' | 'osc' | 'osc-escape'

/** The number a CSI sequence carries, with the terminal's own default when it carries none. */
const countOf = (params: string, fallback: number): number => {
  const digits = params.replace(/^\?/, '').split(';')[0] ?? ''
  const value = Number.parseInt(digits, 10)

  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** A line and a cursor in it, plus the lines already finished. Everything outside a line is dropped. */
export class StreamText {
  #decoder = new TextDecoder()
  #lines: string[] = []
  #line = ''
  #column = 0
  #state: State = 'text'
  #params = ''
  /** A program in the alternate screen (`vim`, `less`, `top`) has no text worth keeping, and its exit redraws the real
   * screen from scratch, so everything between the two escapes is dropped. */
  #alternate = false

  /** Raw bytes, decoded across chunk boundaries so a character split between two frames survives. */
  push(chunk: Uint8Array): void {
    this.#feed(this.#decoder.decode(chunk, { stream: true }))
  }

  /** Already-decoded text: the `env.exec` path hands the reducer strings, and a pipe has no width or carriage return. */
  pushText(text: string): void {
    this.#feed(text)
  }

  /** What the screen showed at the end, without a trailing newline. Every escape this sequence understood is gone. */
  read(): string {
    const finished = this.#line === '' ? this.#lines : [...this.#lines, this.#line]

    return finished.join('\n')
  }

  #feed(text: string): void {
    for (const char of text) {
      switch (this.#state) {
        case 'text':
          this.#plain(char)
          break
        case 'escape':
          this.#escape(char)
          break
        case 'escape-skip':
          // A charset or keypad designation is ESC and one more character; the character itself means nothing here.
          this.#state = 'text'
          break
        case 'csi':
          this.#csi(char)
          break
        case 'osc':
          this.#osc(char)
          break
        case 'osc-escape':
          this.#state = char === '\\' ? 'text' : 'osc'
          break
      }
    }
  }

  #plain(char: string): void {
    // An escape is typed here so dropping the alternate screen still ends: the sequence that leaves it is an escape.
    if (char === '\x1b') {
      this.#state = 'escape'

      return
    }
    if (this.#alternate) return

    if (char === '\n') {
      this.#lines.push(this.#line)
      this.#line = ''
      this.#column = 0
      if (this.#lines.length > MAX_LINES) this.#lines = this.#lines.slice(-MAX_LINES)

      return
    }
    if (char === '\r') {
      this.#column = 0

      return
    }
    if (char === '\b') {
      this.#column = Math.max(0, this.#column - 1)

      return
    }
    if (char < ' ' && char !== '\t') return

    this.#write(char)
  }

  #escape(char: string): void {
    if (char === '[') {
      this.#state = 'csi'
      this.#params = ''

      return
    }
    if (char === ']') {
      this.#state = 'osc'

      return
    }
    // Charset (ESC ( B), keypad mode and the like: one more character belongs to the sequence.
    this.#state = char === '(' || char === ')' || char === '#' || char === '%' ? 'escape-skip' : 'text'
  }

  #csi(char: string): void {
    // A final byte ends the sequence; everything before it is parameters and intermediates.
    if (char >= '@' && char <= '~') {
      this.#state = 'text'
      this.#control(char, this.#params)
      this.#params = ''

      return
    }
    if (this.#params.length < 32) this.#params += char
  }

  #control(final: string, params: string): void {
    switch (final) {
      case 'K':
        this.#eraseLine(params)
        return
      case 'J':
        // Erase in display: only "everything" is worth honouring; the rest is a partial repaint the next frame fixes.
        if (countOf(params, 0) === 2) {
          this.#lines = []
          this.#line = ''
          this.#column = 0
        }
        return
      case 'A':
        this.#up(countOf(params, 1))
        return
      case 'B':
        this.#down(countOf(params, 1))
        return
      case 'C':
        this.#column += countOf(params, 1)
        return
      case 'D':
        this.#column = Math.max(0, this.#column - countOf(params, 1))
        return
      case 'G':
        this.#column = countOf(params, 1) - 1
        return
      case 'H':
      case 'f':
        // Cursor addressing: honour the column, ignore the row. A program that paints a screen is either in the
        // alternate screen, whose contents are dropped, or repainting in place, where the column is the part that
        // decides which text survives.
        this.#column = countOf(params.split(';')[1] ?? '', 1) - 1
        return
      case 'h':
        // The alternate screen, in each of the three sequences that switch to it.
        if (/^\?[0-9;]*(1049|1047|47)/.test(params)) this.#alternate = true
        return
      case 'l':
        if (/^\?(1049|1047|47)/.test(params)) {
          this.#alternate = false
          // The screen the program returns to is the shell's, which it repaints: start from nothing rather than from
          // whatever was on screen before the program hid it.
          this.#lines = []
          this.#line = ''
          this.#column = 0
        }
        return
      default:
        // SGR (colours), modes, scrolling and the rest change how the text is drawn, not which text it is.
        return
    }
  }

  /** `CSI K` and its variants: erase from, to, or all of the current line. */
  #eraseLine(params: string): void {
    const mode = countOf(params, 0)
    if (mode === 2) {
      this.#line = ''

      return
    }
    if (mode === 1) {
      const from = Math.min(this.#column, this.#line.length)
      this.#line = `${' '.repeat(from)}${this.#line.slice(from)}`

      return
    }
    this.#line = this.#line.slice(0, Math.min(this.#column, this.#line.length))
  }

  /**
   * Cursor up rewinds the line that was already finished and makes it the current one: an in-place redraw then
   * overwrites what it is replacing, which is what the program meant by moving up.
   */
  #up(lines: number): void {
    let remaining = lines
    while (remaining > 0 && this.#lines.length > 0) {
      this.#line = this.#lines.pop() ?? ''
      this.#column = 0
      remaining -= 1
    }
  }

  /** Cursor down finishes the current line and starts the next, which is where a moving cursor would end up. */
  #down(lines: number): void {
    for (let remaining = 0; remaining < lines; remaining += 1) {
      this.#lines.push(this.#line)
      this.#line = ''
      this.#column = 0
    }
  }

  #write(char: string): void {
    if (this.#column > MAX_LINE_CHARS) return

    const head = this.#line.slice(0, this.#column)
    const padded = head.length < this.#column ? `${head}${' '.repeat(this.#column - head.length)}` : head
    this.#line = `${padded}${char}${this.#line.slice(this.#column + char.length)}`.slice(0, MAX_LINE_CHARS)
    this.#column += 1
  }

  /** OSC carries titles and hyperlinks: `ESC ] … BEL` or `ESC ] … ESC \`, and the payload is not output. */
  #osc(char: string): void {
    if (char === '\x07') {
      this.#state = 'text'

      return
    }
    if (char === '\x1b') this.#state = 'osc-escape'
  }
}
