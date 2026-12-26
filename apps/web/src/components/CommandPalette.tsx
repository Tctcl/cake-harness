import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectRecord, ThreadRecord } from '@cake/shared';
import type { ScreenId } from './AppFrame.tsx';
import { CloseIcon, SearchIcon } from './NavIcons.tsx';
import type { SettingsTab } from './SettingsModal.tsx';
import { StatusSign } from './StatusSign.tsx';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  threads: ThreadRecord[];
  projects: ProjectRecord[];
  pausedAll: boolean;
  canSeeAdminTab: boolean;
  onNavigate: (screen: ScreenId) => void;
  onSelectThread: (threadId: string) => void;
  onSelectProject: (projectId: string | null) => void;
  onNewChat: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onTogglePauseAll: () => Promise<void>;
}

interface PaletteItem {
  id: string;
  group: 'Action' | 'Screen' | 'Chat' | 'Project' | 'Settings';
  title: string;
  subtitle?: string | undefined;
  shortcut?: string | undefined;
  keywords: string;
  threadStatus?: ThreadRecord['status'] | undefined;
  run: () => void;
}

function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const hay = text.toLowerCase();

  const exactIdx = hay.indexOf(q);
  if (exactIdx !== -1) {
    return exactIdx === 0 ? 120 - hay.length * 0.05 : 90 - exactIdx * 0.2;
  }

  let qi = 0;
  let score = 0;
  let prevMatchIdx = -2;
  for (let hi = 0; hi < hay.length && qi < q.length; hi += 1) {
    if (hay[hi] === q[qi]) {
      const consecutive = hi === prevMatchIdx + 1;
      const boundary = hi === 0 || /[\s/_.:-]/.test(hay[hi - 1] ?? '');
      score += consecutive ? 8 : boundary ? 6 : 2;
      prevMatchIdx = hi;
      qi += 1;
    }
  }
  if (qi < q.length) {
    return 0;
  }
  return score;
}

export function CommandPalette({
  open,
  onClose,
  threads,
  projects,
  pausedAll,
  canSeeAdminTab,
  onNavigate,
  onSelectThread,
  onSelectProject,
  onNewChat,
  onOpenSettings,
  onTogglePauseAll,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const isMac = useMemo(
    () =>
      typeof navigator !== 'undefined' &&
      /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent),
    [],
  );
  const modKey = isMac ? '⌘' : 'Ctrl+';

  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery('');
      setActiveIndex(0);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    } else if (previousFocusRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target.isConnected) {
        target.focus();
      }
    }
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: 'action:new-chat',
        group: 'Action',
        title: 'New chat',
        subtitle: 'Start a new conversation on Start',
        shortcut: `${modKey}N`,
        keywords: 'new chat start compose create thread',
        run: () => {
          onNewChat();
        },
      },
      {
        id: 'action:settings',
        group: 'Action',
        title: 'Settings',
        subtitle: 'Open account, keys, agents, and MCP settings',
        shortcut: `${modKey},`,
        keywords: 'settings preferences config account keys',
        run: () => {
          onOpenSettings();
        },
      },
      {
        id: 'action:pause-all',
        group: 'Action',
        title: pausedAll ? 'Resume All' : 'Pause All',
        subtitle: pausedAll
          ? 'Resume all paused background runs'
          : 'Immediately pause all running work',
        keywords: 'pause resume all stop kill switch safety',
        run: () => {
          void onTogglePauseAll();
        },
      },
    ];

    const screens: PaletteItem[] = [
      {
        id: 'screen:start',
        group: 'Screen',
        title: 'Start',
        subtitle: 'Home, projects, and recent chats',
        keywords: 'screen start home overview',
        run: () => onNavigate('start'),
      },
      {
        id: 'screen:environments',
        group: 'Screen',
        title: 'Environments',
        subtitle: 'Paired PCs, remote workers, and permissions',
        keywords: 'screen environments workers machines devices',
        run: () => onNavigate('environments'),
      },
      {
        id: 'screen:changes',
        group: 'Screen',
        title: 'Changes',
        subtitle: 'Diffs, turn snapshots, checks, and commit',
        keywords: 'screen changes diff git snapshots commit',
        run: () => onNavigate('changes'),
      },
      {
        id: 'screen:learning',
        group: 'Screen',
        title: 'Learning',
        subtitle: 'Lessons, skills, routing, and benchmarks',
        keywords: 'screen learning lessons skills routing market cost',
        run: () => onNavigate('learning'),
      },
    ];

    const settingsTabs: { id: SettingsTab; title: string; subtitle: string }[] = [
      { id: 'account', title: 'Settings · Account', subtitle: 'Profile, theme, password & invites' },
      { id: 'keys', title: 'Settings · API Keys', subtitle: 'Provider keys & custom endpoints' },
      { id: 'agents', title: 'Settings · Agents & ACP', subtitle: 'Local CLIs and worker tools' },
      { id: 'mcp', title: 'Settings · Remote MCP', subtitle: 'Connected MCP servers and Dash' },
      { id: 'alerts', title: 'Settings · Notifications', subtitle: 'Push alerts and project sharing' },
    ];
    if (canSeeAdminTab) {
      settingsTabs.push({
        id: 'admin',
        title: 'Settings · Admin',
        subtitle: 'Users, shared keys, workers & audit',
      });
    }

    const settingsItems: PaletteItem[] = settingsTabs.map((tab) => ({
      id: `settings:${tab.id}`,
      group: 'Settings',
      title: tab.title,
      subtitle: tab.subtitle,
      keywords: `settings ${tab.id} ${tab.title} ${tab.subtitle}`,
      run: () => onOpenSettings(tab.id),
    }));

    const projectItems: PaletteItem[] = projects
      .filter((p) => p.status !== 'archived')
      .map((p) => ({
        id: `project:${p.id}`,
        group: 'Project',
        title: p.name,
        subtitle: `${p.status === 'active' ? 'Active' : 'Paused'} project${p.workspacePath ? ` · ${p.workspacePath}` : ''}`,
        keywords: `project ${p.name} ${p.status} ${p.workspacePath ?? ''}`,
        run: () => {
          onSelectProject(p.id);
          onNavigate('start');
        },
      }));

    const threadItems: PaletteItem[] = threads.map((t) => ({
      id: `thread:${t.id}`,
      group: 'Chat',
      title: t.title,
      subtitle: `${t.environmentLabel ?? 'No environment'} · ${t.model}`,
      keywords: `chat thread ${t.title} ${t.environmentLabel ?? ''} ${t.model} ${t.agentEngine}`,
      threadStatus: pausedAll && t.status === 'running' ? 'paused' : t.status,
      run: () => {
        onSelectThread(t.id);
      },
    }));

    return [...actions, ...screens, ...threadItems, ...projectItems, ...settingsItems];
  }, [
    modKey,
    pausedAll,
    canSeeAdminTab,
    projects,
    threads,
    onNewChat,
    onOpenSettings,
    onTogglePauseAll,
    onNavigate,
    onSelectProject,
    onSelectThread,
  ]);

  const results = useMemo<PaletteItem[]>(() => {
    const q = query.trim();
    if (!q) {
      const actions = allItems.filter((i) => i.group === 'Action');
      const screens = allItems.filter((i) => i.group === 'Screen');
      const chats = allItems.filter((i) => i.group === 'Chat').slice(0, 8);
      const projs = allItems.filter((i) => i.group === 'Project').slice(0, 5);
      const settings = allItems.filter((i) => i.group === 'Settings');
      return [...actions, ...screens, ...chats, ...projs, ...settings];
    }

    const scored: { item: PaletteItem; score: number }[] = [];
    for (const item of allItems) {
      const titleScore = fuzzyScore(q, item.title) * 1.4;
      const metaScore = fuzzyScore(q, `${item.subtitle ?? ''} ${item.keywords}`);
      const best = Math.max(titleScore, metaScore);
      if (best > 0) {
        scored.push({ item, score: best });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 30).map((s) => s.item);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, results.length]);

  useEffect(() => {
    if (!open) return;
    const el = itemRefs.current[activeIndex];
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open) {
    return null;
  }

  const executeItem = (item: PaletteItem): void => {
    onClose();
    item.run();
  };

  return (
    <div
      className="modal-backdrop palette-backdrop"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="modal-card palette-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="palette-input-row">
          <span className="palette-search-icon">
            <SearchIcon size={17} />
          </span>
          <input
            ref={inputRef}
            type="text"
            className="palette-input"
            aria-label="Search commands, chats, projects, and settings"
            placeholder="Jump to a chat, project, screen, or command…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (results.length > 0) {
                  setActiveIndex((prev) => (prev + 1) % results.length);
                }
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (results.length > 0) {
                  setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
                }
              } else if (e.key === 'Enter') {
                const chosen = results[activeIndex] ?? results[0];
                if (chosen) {
                  e.preventDefault();
                  executeItem(chosen);
                }
              }
            }}
          />
          <button
            type="button"
            className="cake-btn cake-btn--icon"
            aria-label="Close command palette"
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="palette-list" role="listbox" aria-label="Command palette results">
          {results.length === 0 ? (
            <div className="palette-empty">No matching commands or chats.</div>
          ) : (
            results.map((item, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={
                    isSelected ? 'palette-item palette-item--active' : 'palette-item'
                  }
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeItem(item)}
                >
                  <span className="palette-item__left">
                    {item.threadStatus ? (
                      <StatusSign status={item.threadStatus} size={18} />
                    ) : (
                      <span className="palette-item__group">{item.group}</span>
                    )}
                    <span className="palette-item__text">
                      <span className="palette-item__title">{item.title}</span>
                      {item.subtitle && (
                        <span className="palette-item__sub">{item.subtitle}</span>
                      )}
                    </span>
                  </span>
                  {item.shortcut && (
                    <kbd className="palette-item__kbd cake-mono">{item.shortcut}</kbd>
                  )}
                </button>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
