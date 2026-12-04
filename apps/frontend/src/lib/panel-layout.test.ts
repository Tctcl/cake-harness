import { describe, expect, it } from 'vitest'

import type { PanelGroup, PanelNode, PanelSplit, PanelTab, SplitDirection } from './panel-layout.ts'
import {
  activateTab,
  closeTab,
  defaultLayout,
  groupOfTab,
  groupsOf,
  makeGroup,
  makeTab,
  moveTab,
  openTab,
  parseLayout,
  resizeSplit,
  tabsOf,
} from './panel-layout.ts'

const tab = (id: string, kind: PanelTab['kind'] = 'info'): PanelTab => ({ id, kind, environmentId: null })

const group = (id: string, ...tabs: PanelTab[]): PanelGroup => ({
  type: 'group',
  id,
  tabs,
  activeId: tabs[0]?.id ?? null,
})

const split = (
  id: string,
  direction: SplitDirection,
  children: readonly PanelNode[],
  sizes?: readonly number[],
): PanelSplit => ({
  type: 'split',
  id,
  direction,
  children: [...children],
  sizes: sizes === undefined ? children.map(() => 1 / children.length) : [...sizes],
})

/** The tree without its generated ids, so a test can say what a drag produced. */
const shape = (node: PanelNode): unknown =>
  node.type === 'group'
    ? { tabs: node.tabs.map((candidate) => candidate.id), active: node.activeId }
    : { [node.direction]: node.children.map(shape) }

const twoGroups = (): PanelNode =>
  split('s1', 'row', [group('g1', tab('a')), group('g2', tab('b'), tab('c'))])

describe('panel layout tree', () => {
  it('opens with one group holding the conversation info', () => {
    const root = defaultLayout()

    expect(root.type).toBe('group')
    expect(groupsOf(root)).toHaveLength(1)
    expect(tabsOf(root).map((open) => open.kind)).toEqual(['info'])
  })

  it('focuses the tab that is already open instead of opening a second one', () => {
    const root = split('s1', 'row', [
      group('g1', tab('a', 'info'), tab('b', 'usage')),
      group('g2', tab('d', 'subagents')),
    ])

    expect(shape(openTab(root, 'g2', tab('c', 'usage')))).toEqual({
      row: [
        { tabs: ['a', 'b'], active: 'b' },
        { tabs: ['d'], active: 'd' },
      ],
    })
  })

  it('allows several terminals at once', () => {
    const root = group('g1', tab('a', 'terminal'))
    const next = openTab(root, 'g1', tab('b', 'terminal'))

    expect(shape(next)).toEqual({ tabs: ['a', 'b'], active: 'b' })
  })

  it('activates a tab in its own group', () => {
    const root = group('g1', tab('a'), tab('b'))
    const active = activateTab(root, 'b')

    expect(shape(active)).toEqual({ tabs: ['a', 'b'], active: 'b' })
    // A tab that is already showing is not redrawn.
    expect(activateTab(active, 'b')).toBe(active)
  })

  it('closes a tab and activates the one that took its place', () => {
    const root = group('g1', tab('a'), tab('b'), tab('c'))

    // Closing a tab that was not showing leaves the showing one alone.
    expect(shape(closeTab(root, 'b'))).toEqual({ tabs: ['a', 'c'], active: 'a' })
    expect(shape(closeTab({ ...root, activeId: 'b' }, 'b'))).toEqual({ tabs: ['a', 'c'], active: 'c' })
    // Closing the active last tab falls back to the one before it.
    const active = { ...group('g1', tab('a'), tab('b')), activeId: 'b' }

    expect(shape(closeTab(active, 'b'))).toEqual({ tabs: ['a'], active: 'a' })
  })

  it('keeps the last group when its last tab closes, so the launcher stays reachable', () => {
    const closed = closeTab(group('g1', tab('a')), 'a')

    expect(groupsOf(closed)).toHaveLength(1)
    expect(tabsOf(closed)).toEqual([])
    expect(closed.type === 'group' ? closed.activeId : 'x').toBeNull()
  })

  it('removes a group whose last tab closed and collapses the split above it', () => {
    const root = split('s1', 'row', [group('g1', tab('a')), group('g2', tab('b'))])

    expect(shape(closeTab(root, 'b'))).toEqual({ tabs: ['a'], active: 'a' })
  })

  it('drops a split from three children to two with the shares rebalanced', () => {
    const root = split(
      's1',
      'row',
      [group('g1', tab('a')), group('g2', tab('b')), group('g3', tab('c'))],
      [0.5, 0.25, 0.25],
    )
    const closed = closeTab(root, 'b')

    expect(closed.type === 'split' ? closed.sizes : []).toEqual([0.6666666666666666, 0.3333333333333333])
    expect(shape(closed)).toEqual({ row: [{ tabs: ['a'], active: 'a' }, { tabs: ['c'], active: 'c' }] })
  })

  it('reorders inside a tab bar, counting the dragged tab in the drop index', () => {
    const root = group('g1', tab('a'), tab('b'), tab('c'))

    // Dropped after `c`: the bar draws three tabs, and taking `a` away shortens it.
    expect(shape(moveTab(root, 'a', { at: 'bar', groupId: 'g1', index: 3 }))).toEqual({
      tabs: ['b', 'c', 'a'],
      active: 'a',
    })
    expect(shape(moveTab(root, 'c', { at: 'bar', groupId: 'g1', index: 0 }))).toEqual({
      tabs: ['c', 'a', 'b'],
      active: 'c',
    })
  })

  it('moves a tab into another group and drops the group it left empty', () => {
    const root = split('s1', 'row', [group('g1', tab('a')), group('g2', tab('b'))])

    expect(shape(moveTab(root, 'a', { at: 'bar', groupId: 'g2', index: 1 }))).toEqual({
      tabs: ['b', 'a'],
      active: 'a',
    })
  })

  it('splits a lone group in each direction', () => {
    const root = group('g1', tab('a'), tab('b'))

    expect(shape(moveTab(root, 'b', { at: 'edge', groupId: 'g1', edge: 'right' }))).toEqual({
      row: [{ tabs: ['a'], active: 'a' }, { tabs: ['b'], active: 'b' }],
    })
    expect(shape(moveTab(root, 'b', { at: 'edge', groupId: 'g1', edge: 'left' }))).toEqual({
      row: [{ tabs: ['b'], active: 'b' }, { tabs: ['a'], active: 'a' }],
    })
    expect(shape(moveTab(root, 'b', { at: 'edge', groupId: 'g1', edge: 'top' }))).toEqual({
      column: [{ tabs: ['b'], active: 'b' }, { tabs: ['a'], active: 'a' }],
    })
    expect(shape(moveTab(root, 'b', { at: 'edge', groupId: 'g1', edge: 'bottom' }))).toEqual({
      column: [{ tabs: ['a'], active: 'a' }, { tabs: ['b'], active: 'b' }],
    })
  })

  it('gives the drop a sibling in a split of the same direction, at half the split child', () => {
    const root = split('s1', 'row', [group('g1', tab('a'), tab('b')), group('g2', tab('c'))], [0.6, 0.4])
    const next = moveTab(root, 'b', { at: 'edge', groupId: 'g1', edge: 'right' })

    expect(shape(next)).toEqual({
      row: [{ tabs: ['a'], active: 'a' }, { tabs: ['b'], active: 'b' }, { tabs: ['c'], active: 'c' }],
    })
    expect(next.type === 'split' ? next.sizes : []).toEqual([0.3, 0.3, 0.4])
  })

  it('nests a new split inside a split of the other direction, keeping the outer size', () => {
    const root = split('s1', 'row', [group('g1', tab('a'), tab('b')), group('g2', tab('c'))], [0.6, 0.4])
    const next = moveTab(root, 'b', { at: 'edge', groupId: 'g1', edge: 'bottom' })

    expect(shape(next)).toEqual({
      row: [
        {
          column: [
            { tabs: ['a'], active: 'a' },
            { tabs: ['b'], active: 'b' },
          ],
        },
        { tabs: ['c'], active: 'c' },
      ],
    })
    expect(next.type === 'split' ? next.sizes : []).toEqual([0.6, 0.4])
    const inner = next.type === 'split' ? next.children[0] : undefined
    expect(inner?.type === 'split' ? inner.sizes : []).toEqual([0.5, 0.5])
  })

  it('does nothing when the only tab of a group is dropped on its own edge', () => {
    const root = group('g1', tab('a'))

    expect(moveTab(root, 'a', { at: 'edge', groupId: 'g1', edge: 'right' })).toBe(root)
  })

  it('resizes a pair without letting either side vanish, and leaves other splits alone', () => {
    const root = split('s1', 'row', [group('g1', tab('a')), group('g2', tab('b'))], [0.5, 0.5])

    const wider = resizeSplit(root, 's1', 0, 0.75)
    expect(wider.type === 'split' ? wider.sizes : []).toEqual([0.75, 0.25])
    const squeezed = resizeSplit(root, 's1', 0, 2)
    const squeezedSizes = squeezed.type === 'split' ? squeezed.sizes : []
    expect(squeezedSizes[0]).toBeCloseTo(0.92)
    expect(squeezedSizes[1]).toBeCloseTo(0.08)
    expect(resizeSplit(root, 's1', 5, 0.5)).toBe(root)
  })

  it('finds tabs and groups wherever they sit', () => {
    const root = twoGroups()

    expect(groupOfTab(root, 'c')?.id).toBe('g2')
    expect(groupOfTab(root, 'gone')).toBeNull()
    expect(tabsOf(root).map((open) => open.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('stored layouts', () => {
  const stored = (root: unknown) => ({ version: 1, root })

  it('round-trips a drawn tree', () => {
    const root = split('s1', 'row', [group('g1', tab('a')), group('g2', tab('b', 'terminal'))], [0.25, 0.75])

    expect(parseLayout(JSON.parse(JSON.stringify(stored(root))))).toEqual(root)
  })

  it('falls back to the default when nothing usable was saved', () => {
    for (const value of [null, 42, 'tree', {}, { version: 2, root: { type: 'group' } }, stored(null)]) {
      const parsed = parseLayout(value)

      expect(groupsOf(parsed)).toHaveLength(1)
      expect(tabsOf(parsed).map((open) => open.kind)).toEqual(['info'])
    }
  })

  it('drops a tab of an unknown kind, the group it emptied, and a split left with one child', () => {
    const parsed = parseLayout(
      stored({
        type: 'split',
        id: 's1',
        direction: 'row',
        sizes: [0.5, 0.5],
        children: [
          { type: 'group', id: 'g1', tabs: [{ id: 'a', kind: 'info', environmentId: null }], activeId: 'a' },
          { type: 'group', id: 'g2', tabs: [{ id: 'b', kind: 'hologram', environmentId: null }], activeId: 'b' },
        ],
      }),
    )

    expect(shape(parsed)).toEqual({ tabs: ['a'], active: 'a' })
  })

  it('repairs an active tab that no longer exists and a size that is not a number', () => {
    const parsed = parseLayout(
      stored({
        type: 'split',
        id: 's1',
        direction: 'column',
        sizes: ['wide', 0],
        children: [
          { type: 'group', id: 'g1', tabs: [{ id: 'a', kind: 'usage', environmentId: null }], activeId: 'gone' },
          { type: 'group', id: 'g2', tabs: [{ id: 'b', kind: 'info', environmentId: 'w1' }], activeId: null },
        ],
      }),
    )

    expect(parsed.type).toBe('split')
    expect(parsed.type === 'split' ? parsed.sizes : []).toEqual([0.5, 0.5])
    const [first, second] = groupsOf(parsed)
    expect(first?.activeId).toBe('a')
    expect(second?.activeId).toBe('b')
    expect(second?.tabs[0]?.environmentId).toBe('w1')
  })

  it('drops duplicate ids rather than drawing two tabs a move could confuse', () => {
    const parsed = parseLayout(
      stored({
        type: 'group',
        id: 'g1',
        tabs: [
          { id: 'a', kind: 'info', environmentId: null },
          { id: 'a', kind: 'usage', environmentId: null },
        ],
        activeId: 'a',
      }),
    )

    expect(tabsOf(parsed)).toHaveLength(1)
  })

  it('builds a group of the right shape for a tab', () => {
    const built = makeGroup(makeTab('terminal', 'environment-1'))

    expect(built.tabs).toHaveLength(1)
    expect(built.activeId).toBe(built.tabs[0]?.id)
    expect(built.tabs[0]?.environmentId).toBe('environment-1')
  })
})
