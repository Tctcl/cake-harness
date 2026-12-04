import { describe, expect, it, vi } from 'vitest'

import { fileMenu, messageMenu, quoted, toolCallMenu } from './context-menu.ts'
import type { MenuEntry } from './context-menu.ts'

/** The labels of a menu, with `·` for a separator, so an assertion reads like the menu does. */
const shapeOf = (items: readonly MenuEntry[]): string[] =>
  items.map((item) =>
    'separator' in item ? '·' : `${item.label}${item.disabled === true ? ' (off)' : ''}`,
  )

describe('fileMenu', () => {
  const actions = {
    open: vi.fn(),
    download: vi.fn(),
    copyPath: vi.fn(),
    copyRelativePath: vi.fn(),
    copyLink: vi.fn(),
  }

  it('offers the same items for a file and a folder, with the actions a folder cannot do turned off', () => {
    expect(shapeOf(fileMenu(actions, { kind: 'file', path: 'src/app.ts' }))).toEqual([
      'Open',
      'Download',
      '·',
      'Copy path',
      'Copy relative path',
      'Copy link',
    ])
    expect(shapeOf(fileMenu(actions, { kind: 'directory', path: 'src' }))).toEqual([
      'Open folder',
      'Download (off)',
      '·',
      'Copy path',
      'Copy relative path',
      'Copy link',
    ])
  })

  it('runs the action of the item that was chosen, and no other', () => {
    const items = fileMenu(actions, { kind: 'file', path: 'src/app.ts' })
    const copyPath = items.find((item) => !('separator' in item) && item.label === 'Copy path')

    if (copyPath === undefined || 'separator' in copyPath) throw new Error('Copy path is missing')
    copyPath.onSelect()

    expect(actions.copyPath).toHaveBeenCalledOnce()
    expect(actions.download).not.toHaveBeenCalled()
  })
})

describe('messageMenu', () => {
  it('offers nothing to copy from an empty message', () => {
    const items = messageMenu({ copy: vi.fn(), copyQuote: vi.fn() }, { text: '' })

    expect(shapeOf(items)).toEqual(['Copy (off)', 'Copy as quote (off)'])
  })

  it('quotes every line, empty ones included', () => {
    expect(quoted('one\n\ntwo')).toBe('> one\n>\n> two')
  })
})

describe('toolCallMenu', () => {
  it('turns off what the call does not have', () => {
    const actions = { copyArguments: vi.fn(), copyResult: vi.fn() }

    expect(shapeOf(toolCallMenu(actions, { arguments: '{}', result: null }))).toEqual([
      'Copy arguments',
      'Copy result (off)',
    ])
    expect(shapeOf(toolCallMenu(actions, { arguments: null, result: 'ok' }))).toEqual([
      'Copy arguments (off)',
      'Copy result',
    ])
  })
})
