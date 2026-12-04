import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import type { PanelGroup, PanelNode, PanelSplit, PanelTab } from '../../lib/panel-layout.ts'
import { groupsOf, tabsOf } from '../../lib/panel-layout.ts'
import { TooltipProvider } from '../ui/tooltip.tsx'
import { RightPanel } from './right-panel.tsx'

// xterm needs a real canvas and matchMedia, neither of which jsdom provides; these tests only exercise the tab chrome.
vi.mock('@xterm/xterm', () => ({ Terminal: class { loadAddon() {} open() {} dispose() {} } }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))

const tab = (id: string, kind: PanelTab['kind'] = 'info'): PanelTab => ({ id, kind, environmentId: null })

const group = (id: string, ...tabs: PanelTab[]): PanelGroup => ({
  type: 'group',
  id,
  tabs,
  activeId: tabs[0]?.id ?? null,
})

const split = (id: string, children: readonly PanelNode[]): PanelSplit => ({
  type: 'split',
  id,
  direction: 'row',
  children: [...children],
  sizes: children.map(() => 1 / children.length),
})

/** The shell owns the layout, so the harness has to own it here too: the panel is drawn from what it is handed back. */
function Harness({ initial, onChange }: { initial: PanelNode; onChange: (next: PanelNode) => void }) {
  const [layout, setLayout] = useState(initial)

  return (
    <TooltipProvider>
      <RightPanel
        layout={layout}
        onChange={(next) => {
          onChange(next)
          setLayout(next)
        }}
        thread={null}
        workspace={null}
        environmentId={null}
        onRenamed={() => {}}
        onHide={() => {}}
      />
    </TooltipProvider>
  )
}

const renderPanel = (layout: PanelNode) => {
  const onChange = vi.fn()
  render(<Harness initial={layout} onChange={onChange} />)

  return { onChange, last: () => onChange.mock.calls.at(-1)?.[0] as PanelNode | undefined }
}

/** jsdom has no drag payload of its own; the shell only writes to it and asks the same object back. */
const dataTransfer = () => ({
  effectAllowed: '',
  dropEffect: '',
  setData: vi.fn(),
  getData: () => '',
})

describe('RightPanel', () => {
  it('shows a launcher in an empty group and opens the panel that is picked', () => {
    const { last } = renderPanel(group('g1'))

    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Sub agents' }))

    const tabs = tabsOf(last() ?? group('g1'))
    expect(tabs.map((open) => open.kind)).toEqual(['subagents'])
  })

  it('adds a tab from the menu at the end of the bar', async () => {
    const { last } = renderPanel(group('g1', tab('a')))

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Add a panel' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Terminal' }))

    expect(tabsOf(last() ?? group('g1')).map((open) => open.kind)).toEqual(['info', 'terminal'])
  })

  it('numbers the terminals so several of them can be told apart', async () => {
    renderPanel(group('g1', tab('a', 'terminal'), tab('b', 'terminal')))

    expect(screen.getByRole('tab', { name: 'Terminal' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Terminal 2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close Terminal 2' })).toBeInTheDocument()

    // A third terminal opened from the menu takes the next number.
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Add a panel' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Terminal' }))
    expect(screen.getByRole('tab', { name: 'Terminal 3' })).toBeInTheDocument()
  })

  it('closes a tab from its own button, leaving the group with a launcher', () => {
    const { last } = renderPanel(group('g1', tab('a')))

    fireEvent.click(screen.getByRole('button', { name: 'Close Conversation info' }))

    const next = last()
    expect(next === undefined ? [] : tabsOf(next)).toHaveLength(0)
    expect(screen.getByText('Open a panel')).toBeInTheDocument()
  })

  it('moves a dragged tab into another group and focuses it there', () => {
    const { last } = renderPanel(
      split('s1', [group('g1', tab('a'), tab('b', 'usage')), group('g2', tab('c', 'subagents'))]),
    )
    const payload = dataTransfer()

    fireEvent.dragStart(screen.getByRole('tab', { name: 'Usage' }).closest('[data-tab-id]') as Element, {
      dataTransfer: payload,
    })
    const target = screen.getByRole('tab', { name: 'Sub agents' }).closest('[role="tablist"]') as Element
    fireEvent.dragOver(target, { dataTransfer: payload })
    fireEvent.drop(target, { dataTransfer: payload, clientX: 999 })

    const next = last() ?? group('g1')
    expect(groupsOf(next).map((each) => each.tabs.map((open) => open.id))).toEqual([['a'], ['c', 'b']])
    expect(groupsOf(next)[1]?.activeId).toBe('b')
  })

  it('splits the group a tab is dropped on the edge of', () => {
    const { last } = renderPanel(group('g1', tab('a'), tab('b', 'usage')))
    const payload = dataTransfer()

    fireEvent.dragStart(screen.getByRole('tab', { name: 'Usage' }).closest('[data-tab-id]') as Element, {
      dataTransfer: payload,
    })
    // The zones only exist while a tab is in the air.
    fireEvent.drop(screen.getByLabelText('Panel tabs').ownerDocument.querySelector('[data-drop-edge="right"]') as Element, {
      dataTransfer: payload,
    })

    const next = last() ?? group('g1')
    expect(next.type).toBe('split')
    expect(next.type === 'split' ? next.direction : null).toBe('row')
    expect(groupsOf(next).map((each) => each.tabs.map((open) => open.id))).toEqual([['a'], ['b']])
  })
})
