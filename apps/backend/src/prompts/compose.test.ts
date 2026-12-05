import { describe, expect, it, vi } from 'vitest'

import { compose, render } from './compose.js'
import { defineFragment } from './fragment.js'
import { APP_SYSTEM_PROMPT_FRAGMENTS } from './registry.js'

const greeting = defineFragment('test.greeting', 'L0', 'Hello, {name}.')
const tools = defineFragment('test.tools', 'L4', 'Tools: {tools}')
const other = defineFragment('test.other', 'L0', 'Done.')

describe('render', () => {
  it('fills every slot and leaves text without slots alone', () => {
    expect(render(greeting, { name: 'Ada' })).toBe('Hello, Ada.')
    expect(render(other)).toBe('Done.')
  })

  it('fills a value that itself carries braces without re-rendering it', () => {
    expect(render(tools, { tools: 'name ({purpose})' })).toBe('Tools: name ({purpose})')
  })

  it('throws on a slot it has no value for, rather than sending a placeholder to the model', () => {
    expect(() => render(greeting)).toThrow('test.greeting has no value for {name}')
  })

  it('does not mistake prose punctuation for a slot', () => {
    expect(render(defineFragment('test.braces', 'L0', 'A set {Upper} and an empty {} stay as they are.')))
      .toBe('A set {Upper} and an empty {} stay as they are.')
  })
})

describe('compose', () => {
  const values = { name: 'Ada', tools: 'read' }

  it('joins the fragments with the blank line that separates two blocks', () => {
    expect(compose([greeting, other], { values }).text).toBe('Hello, Ada.\n\nDone.')
    expect(compose([])).toEqual({ layers: [], text: '', provenance: [] })
  })

  it('names the layers it touched, in the order they first appear', () => {
    expect(compose([greeting, tools, other], { values }).layers).toEqual(['L0', 'L4'])
  })

  it('measures each fragment and accounts for the whole text', () => {
    const composed = compose([greeting, tools], { values })

    expect(composed.provenance).toEqual([
      { id: 'test.greeting', layer: 'L0', chars: 'Hello, Ada.'.length, origin: 'registry' },
      { id: 'test.tools', layer: 'L4', chars: 'Tools: read'.length, origin: 'registry' },
    ])
    // The separators are the only characters no fragment owns, so nothing is unaccounted for.
    const measured = composed.provenance.reduce((total, entry) => total + entry.chars, 0)
    expect(measured + 2 * (composed.provenance.length - 1)).toBe(composed.text.length)
  })

  it('is pure: the same fragments render the same bytes, whatever the clock says', () => {
    const first = compose(APP_SYSTEM_PROMPT_FRAGMENTS).text
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2031-02-03T04:05:06Z'))
      expect(compose(APP_SYSTEM_PROMPT_FRAGMENTS).text).toBe(first)
      vi.setSystemTime(new Date('1999-12-31T23:59:59Z'))
      expect(compose(APP_SYSTEM_PROMPT_FRAGMENTS).text).toBe(first)
    } finally {
      vi.useRealTimers()
    }
    // Nothing is appended per call: composing twice in a row is the same prompt, not a growing one.
    expect(compose(APP_SYSTEM_PROMPT_FRAGMENTS).text).toBe(first)
  })

  it('leaves its input alone, so the registry cannot be edited by rendering it', () => {
    const before = APP_SYSTEM_PROMPT_FRAGMENTS.map((fragment) => fragment.text)
    compose(APP_SYSTEM_PROMPT_FRAGMENTS, { values })

    expect(APP_SYSTEM_PROMPT_FRAGMENTS.map((fragment) => fragment.text)).toEqual(before)
    expect(Object.isFrozen(APP_SYSTEM_PROMPT_FRAGMENTS)).toBe(true)
  })
})
