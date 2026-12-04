/**
 * The right sidebar as a tree: leaves are tab groups, and an inner node is a split that gives each child a share of the
 * space. Every edit is a pure function of the tree, so the shape a drag produces is a value that can be asserted in a
 * test instead of a sequence of state updates.
 *
 * Invariants, held by every function here and re-established by `parseLayout` for anything that comes back from storage:
 * - the tree has at least one group, and never a group with no tabs except a lone one (the launcher);
 * - a split has two or more children, one size per child, positive and summing to 1;
 * - tab and group ids are unique, and a group's `activeId` names one of its own tabs.
 */

export const PANEL_KINDS = [
  'agent-shell',
  'files',
  'info',
  'insights',
  'subagents',
  'todos',
  'terminal',
  'triggers',
  'usage',
] as const
export type PanelKind = (typeof PANEL_KINDS)[number]

/** What the kind is called when there is room for it: the menu that opens a tab, and a close button's label. */
export const PANEL_KIND_LABEL: Readonly<Record<PanelKind, string>> = {
  'agent-shell': 'Agent shell',
  files: 'Files',
  info: 'Conversation info',
  insights: 'Insights',
  subagents: 'Sub agents',
  todos: 'Todos',
  terminal: 'Terminal',
  triggers: 'Triggers',
  usage: 'Provider usage',
}

/** What the kind is called in a tab bar, where two words already cost a third of the width. */
export const PANEL_KIND_TITLE: Readonly<Record<PanelKind, string>> = {
  'agent-shell': 'Agent',
  files: 'Files',
  info: 'Info',
  insights: 'Insights',
  subagents: 'Sub agents',
  todos: 'Todos',
  terminal: 'Terminal',
  triggers: 'Triggers',
  usage: 'Usage',
}

/** One open view. A tab lives in exactly one group; splitting and moving carry the same tab, never a copy of it. */
export interface PanelTab {
  readonly id: string
  readonly kind: PanelKind
  /**
   * The environment a terminal or files tab was opened for. `null` follows whichever conversation is open, which is what
   * a tab opened from the launcher wants; one opened from Settings → Environments pins that environment instead.
   */
  readonly environmentId: string | null
}

export interface PanelGroup {
  readonly type: 'group'
  readonly id: string
  readonly tabs: readonly PanelTab[]
  /** The tab this group shows; `null` only for an empty group, which shows the launcher. */
  readonly activeId: string | null
}

export type SplitDirection = 'row' | 'column'

export interface PanelSplit {
  readonly type: 'split'
  readonly id: string
  /** `row` puts its children side by side, `column` stacks them. */
  readonly direction: SplitDirection
  /** One share per child, in order, summing to 1. */
  readonly sizes: readonly number[]
  readonly children: readonly PanelNode[]
}

export type PanelNode = PanelGroup | PanelSplit

export type DropEdge = 'left' | 'right' | 'top' | 'bottom'

/** Where a dragged tab lands: at a position of a tab bar, or on an edge of a group, which splits that group. */
export type DropTarget =
  | { readonly at: 'bar'; readonly groupId: string; readonly index: number }
  | { readonly at: 'edge'; readonly groupId: string; readonly edge: DropEdge }

/** No group is ever squeezed out of sight by a drag of a split handle. */
const MIN_SHARE = 0.08

/** The stored shape carries a version so a future layout change can ignore data it does not understand. */
const LAYOUT_VERSION = 1

const LAYOUT_STORAGE_KEY = 'cake-panel-layout'
const CHROME_STORAGE_KEY = 'cake-panel-chrome'

export const PANEL_WIDTH = { min: 260, max: 760, open: 380 } as const

/** Which columns are shown and how wide the right one is; the geometry of the shell rather than of its contents. */
export interface PanelChrome {
  readonly leftOpen: boolean
  readonly rightOpen: boolean
  readonly rightWidth: number
}

export const DEFAULT_CHROME: PanelChrome = { leftOpen: true, rightOpen: false, rightWidth: PANEL_WIDTH.open }

const uniqueId = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`

export const newGroupId = (): string => uniqueId('group')

export const makeTab = (kind: PanelKind, environmentId: string | null = null): PanelTab => ({
  id: uniqueId('tab'),
  kind,
  environmentId,
})

export const makeGroup = (tab: PanelTab | null = null): PanelGroup => ({
  type: 'group',
  id: newGroupId(),
  tabs: tab === null ? [] : [tab],
  activeId: tab?.id ?? null,
})

/**
 * Open the agent's shell tab, or show it if it is already somewhere in the tree. It is a singleton like the other kinds:
 * one tab follows the open conversation, whatever runs inside it, so it can never become tab spam.
 */
export function openAgentShell(root: PanelNode): PanelNode {
  const open = tabsOf(root).find((tab) => tab.kind === 'agent-shell')
  if (open !== undefined) return activateTab(root, open.id)
  const groupId = firstGroupId(root)

  return groupId === null ? root : openTab(root, groupId, makeTab('agent-shell'))
}

/** What the right column holds before anything was opened or after storage held nothing usable: the conversation's info. */
export const defaultLayout = (): PanelNode => makeGroup(makeTab('info'))

const isGroup = (node: PanelNode): node is PanelGroup => node.type === 'group'

const normalized = (sizes: readonly number[]): number[] => {
  const total = sizes.reduce((sum, size) => sum + size, 0)

  return total > 0 ? sizes.map((size) => size / total) : sizes.map(() => 1 / sizes.length)
}

const share = (sizes: readonly number[], index: number, count: number): number => {
  const size = sizes[index]

  return size === undefined || !Number.isFinite(size) || size <= 0 ? 1 / count : size
}

/** Every group of the tree, in the order they are drawn. */
export const groupsOf = (node: PanelNode): PanelGroup[] =>
  isGroup(node) ? [node] : node.children.flatMap((child) => groupsOf(child))

/** Every tab of the tree, in the order they are drawn. */
export const tabsOf = (node: PanelNode): PanelTab[] => groupsOf(node).flatMap((group) => group.tabs)

export const groupById = (node: PanelNode, groupId: string): PanelGroup | null =>
  groupsOf(node).find((group) => group.id === groupId) ?? null

export const groupOfTab = (node: PanelNode, tabId: string): PanelGroup | null =>
  groupsOf(node).find((group) => group.tabs.some((tab) => tab.id === tabId)) ?? null

export const tabById = (node: PanelNode, tabId: string): PanelTab | null =>
  tabsOf(node).find((tab) => tab.id === tabId) ?? null

/** The group a tab opened without a tab bar goes to: the first one, in the order they are drawn. */
export const firstGroupId = (node: PanelNode): string | null => groupsOf(node)[0]?.id ?? null

/**
 * Rebuild a tree with `change` applied to every group. A group left with no tabs is dropped, and a split left with one
 * child is replaced by that child, so no edit can leave a group that shows nothing beside a group that shows something.
 * Answers `null` when the whole tree was dropped, which is the caller's signal to build a launcher.
 */
function mapGroups(node: PanelNode, change: (group: PanelGroup) => PanelGroup): PanelNode | null {
  if (isGroup(node)) {
    const next = change(node)

    return next.tabs.length === 0 ? null : next
  }

  const children: PanelNode[] = []
  const sizes: number[] = []
  node.children.forEach((child, index) => {
    const next = mapGroups(child, change)
    if (next === null) return
    children.push(next)
    sizes.push(share(node.sizes, index, node.children.length))
  })

  const [sole] = children
  if (sole === undefined) return null
  if (children.length === 1) return sole

  return { ...node, children, sizes: normalized(sizes) }
}

function changeGroup(root: PanelNode, groupId: string, change: (group: PanelGroup) => PanelGroup): PanelNode {
  return mapGroups(root, (group) => (group.id === groupId ? change(group) : group)) ?? root
}

const containsGroup = (node: PanelNode, groupId: string): boolean =>
  groupsOf(node).some((group) => group.id === groupId)

/**
 * Open a tab in a group. Only terminals may be open twice: the other kinds describe the one open conversation, so
 * asking for them again focuses the tab that already exists rather than drawing the same answer in two places.
 */
export function openTab(root: PanelNode, groupId: string, tab: PanelTab): PanelNode {
  if (tab.kind !== 'terminal') {
    const open = tabsOf(root).find((candidate) => candidate.kind === tab.kind)
    if (open !== undefined) return activateTab(root, open.id)
  }

  return changeGroup(root, groupId, (group) => ({
    ...group,
    tabs: [...group.tabs, tab],
    activeId: tab.id,
  }))
}

export function activateTab(root: PanelNode, tabId: string): PanelNode {
  const group = groupOfTab(root, tabId)
  if (group === null || group.activeId === tabId) return root

  return changeGroup(root, group.id, (current) => ({ ...current, activeId: tabId }))
}

/** Removes one tab and prunes the tree, keeping the tab's group alive even when that leaves it empty. */
function detachTab(root: PanelNode, tabId: string): PanelNode | null {
  const group = groupOfTab(root, tabId)
  if (group === null) return root

  const index = group.tabs.findIndex((tab) => tab.id === tabId)
  const remaining = group.tabs.filter((tab) => tab.id !== tabId)
  // The tab that took the closed one's place, or the one before it, becomes active: an editor's habit, not a jump to the end.
  const neighbour = remaining[index] ?? remaining[index - 1] ?? null

  return mapGroups(root, (candidate) =>
    candidate.id === group.id
      ? {
          ...candidate,
          tabs: remaining,
          activeId: candidate.activeId === tabId ? (neighbour?.id ?? null) : candidate.activeId,
        }
      : candidate,
  )
}

/**
 * Close a tab. The last group is kept even when it empties: with nothing open it shows the launcher, which is the only
 * way back to a panel once every tab is closed.
 */
export function closeTab(root: PanelNode, tabId: string): PanelNode {
  const group = groupOfTab(root, tabId)
  const closed = detachTab(root, tabId)
  if (closed !== null) return closed

  return { type: 'group', id: group?.id ?? newGroupId(), tabs: [], activeId: null }
}

function insertAtBar(root: PanelNode, groupId: string, index: number, tab: PanelTab): PanelNode {
  return changeGroup(root, groupId, (group) => {
    const at = Math.max(0, Math.min(index, group.tabs.length))

    return {
      ...group,
      tabs: [...group.tabs.slice(0, at), tab, ...group.tabs.slice(at)],
      activeId: tab.id,
    }
  })
}

function reorder(root: PanelNode, groupId: string, tabId: string, index: number): PanelNode {
  return changeGroup(root, groupId, (group) => {
    const from = group.tabs.findIndex((tab) => tab.id === tabId)
    const moved = group.tabs[from]
    if (moved === undefined) return group

    const remaining = group.tabs.filter((tab) => tab.id !== tabId)
    // `index` counts the tabs as they are drawn, so a tab taken from before the drop point shortens the list by one.
    const at = Math.max(0, Math.min(index > from ? index - 1 : index, remaining.length))
    if (at === from) return group

    return {
      ...group,
      tabs: [...remaining.slice(0, at), moved, ...remaining.slice(at)],
      activeId: tabId,
    }
  })
}

/**
 * Put `inserted` next to the group `groupId` along `direction`. A split of the same direction gains a sibling at half the
 * space it gave that child; a split of the other direction (or a lone group) wraps the child in a new split.
 */
function splitGroup(
  root: PanelNode,
  groupId: string,
  direction: SplitDirection,
  before: boolean,
  inserted: PanelNode,
): PanelNode {
  if (isGroup(root)) {
    if (root.id !== groupId) return root

    return {
      type: 'split',
      id: newGroupId(),
      direction,
      sizes: [0.5, 0.5],
      children: before ? [inserted, root] : [root, inserted],
    }
  }

  const index = root.children.findIndex((child) => containsGroup(child, groupId))
  const child = root.children[index]
  if (index === -1 || child === undefined) return root

  if (root.direction !== direction) {
    return {
      ...root,
      children: root.children.map((candidate, position) =>
        position === index ? splitGroup(candidate, groupId, direction, before, inserted) : candidate,
      ),
    }
  }

  const size = share(root.sizes, index, root.children.length)
  const at = before ? index : index + 1
  const sizes = [...root.sizes]
  const children = [...root.children]
  children.splice(at, 0, inserted)
  sizes.splice(at, 0, size / 2)
  // The child that was split keeps its place at half of what it had; the newcomer takes the other half.
  sizes[before ? index + 1 : index] = size / 2

  return { ...root, children, sizes }
}

/**
 * Move a tab to where it was dropped. Onto a tab bar it is inserted at that position; onto an edge of a group that group
 * is split and the tab becomes the new group. A group holding nothing but the dragged tab cannot become two groups, so
 * dropping that tab on its own edge is not a move.
 */
export function moveTab(root: PanelNode, tabId: string, target: DropTarget): PanelNode {
  const tab = tabById(root, tabId)
  const source = groupOfTab(root, tabId)
  if (tab === null || source === null) return root

  if (target.at === 'bar') {
    if (target.groupId === source.id) return reorder(root, source.id, tabId, target.index)

    const without = detachTab(root, tabId)

    return without === null ? root : insertAtBar(without, target.groupId, target.index, tab)
  }

  if (target.groupId === source.id && source.tabs.length === 1) return root

  const without = detachTab(root, tabId)
  if (without === null) return root

  const direction: SplitDirection = target.edge === 'left' || target.edge === 'right' ? 'row' : 'column'
  const before = target.edge === 'left' || target.edge === 'top'

  return splitGroup(without, target.groupId, direction, before, makeGroup(tab))
}

/** Set how much of the pair `index`/`index + 1` goes to the first of them, from a share of that pair. */
export function resizeSplit(root: PanelNode, splitId: string, index: number, lead: number): PanelNode {
  if (isGroup(root)) return root

  if (root.id === splitId) {
    const first = root.sizes[index]
    const second = root.sizes[index + 1]
    if (first === undefined || second === undefined) return root

    const total = first + second
    const clamped = Math.min(Math.max(lead, MIN_SHARE), 1 - MIN_SHARE)
    const sizes = [...root.sizes]
    sizes[index] = clamped * total
    sizes[index + 1] = (1 - clamped) * total

    return { ...root, sizes }
  }

  const children = root.children.map((child) => resizeSplit(child, splitId, index, lead))

  return children.some((child, position) => child !== root.children[position]) ? { ...root, children } : root
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isKind = (value: unknown): value is PanelKind =>
  typeof value === 'string' && (PANEL_KINDS as readonly string[]).includes(value)

/** One stored tab, or `null` when it cannot be drawn: an unknown kind belongs to a newer build, not to a broken one. */
function sanitizeTab(raw: unknown, seen: Set<string>): PanelTab | null {
  if (!isRecord(raw)) return null

  const { id, kind, environmentId } = raw
  if (typeof id !== 'string' || id === '' || !isKind(kind)) return null
  if (seen.has(id)) return null
  seen.add(id)

  return { id, kind, environmentId: typeof environmentId === 'string' ? environmentId : null }
}

/**
 * A stored tree, repaired: unknown kinds and duplicate ids are dropped, a group's active tab is made to name one of its
 * own, and splits that lost children are rebalanced. `null` means nothing usable was left, and the caller starts over.
 */
function sanitizeNode(raw: unknown, seen: Set<string>): PanelNode | null {
  if (!isRecord(raw)) return null

  if (raw['type'] === 'group') {
    const id = raw['id']
    if (typeof id !== 'string' || id === '' || seen.has(id)) return null
    seen.add(id)

    const tabs = Array.isArray(raw['tabs'])
      ? raw['tabs'].flatMap((tab) => {
          const sanitized = sanitizeTab(tab, seen)

          return sanitized === null ? [] : [sanitized]
        })
      : []
    const stored = raw['activeId']
    const activeId = typeof stored === 'string' ? stored : null
    const active = tabs.some((tab) => tab.id === activeId) ? activeId : (tabs[0]?.id ?? null)

    return { type: 'group', id, tabs, activeId: active }
  }

  if (raw['type'] === 'split') {
    const id = raw['id']
    const direction = raw['direction']
    if (typeof id !== 'string' || id === '' || seen.has(id)) return null
    if (direction !== 'row' && direction !== 'column') return null
    seen.add(id)

    const stored = Array.isArray(raw['children']) ? raw['children'] : []
    const storedSizes = Array.isArray(raw['sizes']) ? raw['sizes'] : []
    const children: PanelNode[] = []
    const sizes: number[] = []
    stored.forEach((child, index) => {
      const sanitized = sanitizeNode(child, seen)
      // Only the tree as a whole may be an empty group (the launcher); beside a sibling it would be a hole.
      if (sanitized === null || (sanitized.type === 'group' && sanitized.tabs.length === 0)) return
      children.push(sanitized)
      const size = storedSizes[index]
      sizes.push(typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 1 / stored.length)
    })

    const [sole] = children
    if (sole === undefined) return null
    if (children.length === 1) return sole

    return { type: 'split', id, direction, sizes: normalized(sizes), children }
  }

  return null
}

/** Whatever storage held, as a tree: the saved layout when it is still drawable, the default one otherwise. */
export function parseLayout(value: unknown): PanelNode {
  const root = isRecord(value) && value['version'] === LAYOUT_VERSION ? value['root'] : null

  return sanitizeNode(root, new Set()) ?? defaultLayout()
}

/** The layout saved in this browser, or the default one when there is none or it is unusable (a private window throws). */
export function readLayout(): PanelNode {
  try {
    const stored = localStorage.getItem(LAYOUT_STORAGE_KEY)

    return stored === null ? defaultLayout() : parseLayout(JSON.parse(stored))
  } catch {
    return defaultLayout()
  }
}

export function writeLayout(layout: PanelNode): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ version: LAYOUT_VERSION, root: layout }))
  } catch {
    // Storage refused (a private window, or quota): the layout still holds for this session.
  }
}

const clampWidth = (width: number): number =>
  Math.round(Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, width)))

export function readChrome(): PanelChrome {
  try {
    const stored = localStorage.getItem(CHROME_STORAGE_KEY)
    if (stored === null) return DEFAULT_CHROME

    const parsed: unknown = JSON.parse(stored)
    if (!isRecord(parsed)) return DEFAULT_CHROME

    const { leftOpen, rightOpen, rightWidth } = parsed

    return {
      leftOpen: typeof leftOpen === 'boolean' ? leftOpen : DEFAULT_CHROME.leftOpen,
      rightOpen: typeof rightOpen === 'boolean' ? rightOpen : DEFAULT_CHROME.rightOpen,
      rightWidth: typeof rightWidth === 'number' && Number.isFinite(rightWidth)
        ? clampWidth(rightWidth)
        : DEFAULT_CHROME.rightWidth,
    }
  } catch {
    return DEFAULT_CHROME
  }
}

export function writeChrome(chrome: PanelChrome): void {
  try {
    localStorage.setItem(CHROME_STORAGE_KEY, JSON.stringify(chrome))
  } catch {
    // Same as above: the column keeps its width for this session.
  }
}
