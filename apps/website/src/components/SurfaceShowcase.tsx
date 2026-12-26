'use client';
import Link from 'next/link';
import { useState } from 'react';
import {
  DESKTOP_THREADS,
  INSPECTOR_FILES,
  STATUS_LEGEND,
  type ApprovalResolution,
  type CakeStatus,
  type InspectorTabId,
  type SurfaceTabId,
} from '../data/showcaseData.ts';
import {
  ArrowRightIcon,
  CakeStatusSign,
  GitHubIcon,
  MonitorIcon,
  PauseIcon,
  PhoneIcon,
  PlayIcon,
  TerminalIcon,
} from './Icons.tsx';
import { site } from '../site.config.ts';

function getThreadDisplayStatus(
  baseStatus: CakeStatus,
  pausedAll: boolean,
  approval: ApprovalResolution,
): CakeStatus {
  if (pausedAll && (baseStatus === 'running' || baseStatus === 'needs-you')) {
    return 'paused';
  }
  if (baseStatus === 'needs-you') {
    if (approval === 'allowed') return 'finished';
    if (approval === 'denied') return 'paused';
  }
  return baseStatus;
}

export function SurfaceShowcase() {
  const [activeSurface, setActiveSurface] = useState<SurfaceTabId>('desktop');
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId>('files');
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [pausedAll, setPausedAll] = useState<boolean>(false);
  const [approval, setApproval] = useState<ApprovalResolution>('pending');

  const activeThreadStatus = getThreadDisplayStatus('needs-you', pausedAll, approval);
  const subagentStatus: CakeStatus = pausedAll ? 'paused' : 'running';

  return (
    <section id="surfaces" className="hero-section">
      <div className="site-container">
        <div className="hero-head">
          <div className="hero-eyebrow">
            <CakeStatusSign status={pausedAll ? 'paused' : 'running'} size={13} />
            <span>Early alpha · Free and open source</span>
          </div>

          <h1 className="hero-title">One calm AI harness. Everywhere you work.</h1>

          <p className="hero-subtitle">
            Run AI agents on your own server and reach them from your computer, your phone and the
            terminal. Start a task at your desk and approve the next step from your phone.
          </p>

          <div className="hero-ctas">
            <a href="#download" className="btn btn--primary">
              <span>Download the alpha</span>
              <ArrowRightIcon size={15} />
            </a>
            <Link href="/docs/" className="btn btn--outline">
              Read the docs
            </Link>
            <a
              href={site.repo}
              className="btn btn--outline"
            >
              <GitHubIcon size={15} />
              <span>View on GitHub</span>
            </a>
          </div>

          <div className="status-legend" aria-label="What the signs mean">
            {STATUS_LEGEND.map((item) => (
              <span key={item.status} className="status-legend__item">
                <CakeStatusSign status={item.status} size={13} />
                <span>{item.label}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="showcase-shell">
          <div className="surface-tabs-bar">
            <div className="surface-tabs" role="tablist" aria-label="Where you use Cake">
              <button
                type="button"
                role="tab"
                aria-selected={activeSurface === 'desktop'}
                className={`surface-tab ${activeSurface === 'desktop' ? 'surface-tab--active' : ''}`}
                onClick={() => setActiveSurface('desktop')}
              >
                <MonitorIcon size={15} />
                <span>Desktop</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSurface === 'phone'}
                className={`surface-tab ${activeSurface === 'phone' ? 'surface-tab--active' : ''}`}
                onClick={() => setActiveSurface('phone')}
              >
                <PhoneIcon size={15} />
                <span>Phone</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSurface === 'tui'}
                className={`surface-tab ${activeSurface === 'tui' ? 'surface-tab--active' : ''}`}
                onClick={() => setActiveSurface('tui')}
              >
                <TerminalIcon size={15} />
                <span>Terminal</span>
              </button>
            </div>

            <div className="showcase-sync-note">
              <CakeStatusSign status={activeThreadStatus} size={13} />
              <span>
                The same chat on all three: <code>fix/approval-hash-replay</code>
              </span>
              {approval !== 'pending' && (
                <button
                  type="button"
                  className="btn btn--sm btn--outline"
                  onClick={() => setApproval('pending')}
                >
                  Ask again
                </button>
              )}
            </div>
          </div>

          {activeSurface === 'desktop' && (
            <div className="showcase-stage" key="desktop">
              <div className="desktop-window">
                <div className="window-titlebar">
                  <div className="window-dots" aria-hidden="true">
                    <span className="window-dot" />
                    <span className="window-dot" />
                    <span className="window-dot" />
                  </div>
                  <div className="window-titlebar__center">
                    <span>cake-desktop</span>
                    <span>·</span>
                    <span>hub: cake.example.com</span>
                  </div>
                  <button
                    type="button"
                    className="window-pill"
                    onClick={() => setInspectorOpen((prev) => !prev)}
                  >
                    {inspectorOpen ? 'Hide Inspector' : 'Open Inspector'}
                  </button>
                </div>

                <div
                  className="desktop-body"
                  style={
                    inspectorOpen
                      ? undefined
                      : { gridTemplateColumns: '224px minmax(0, 1fr)' }
                  }
                >
                  <aside className="desktop-sidebar" aria-label="Projects and threads">
                    <div>
                      <h2 className="sidebar-group-title">Active threads</h2>
                      <div className="thread-list">
                        {DESKTOP_THREADS.map((thread) => {
                          const displayStatus = getThreadDisplayStatus(
                            thread.status,
                            pausedAll,
                            approval,
                          );
                          return (
                            <div
                              key={thread.id}
                              className={`thread-row ${thread.active ? 'thread-row--active' : ''}`}
                            >
                              <CakeStatusSign status={displayStatus} size={14} />
                              <div>
                                <div>{thread.title}</div>
                                <span className="thread-row__meta">
                                  {thread.project} · {thread.model}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <h2 className="sidebar-group-title">Connected workers</h2>
                      <div className="inspector-kv">
                        <span className="inspector-kv__label">Home PC (WSS)</span>
                        <span className="inspector-kv__val">Online</span>
                      </div>
                    </div>
                  </aside>

                  <div className="desktop-chat">
                    <div className="chat-stream">
                      <div className="chat-user-msg">
                        Bind approval replay tokens to exact command SHA-256 hashes and verify on
                        Home PC.
                      </div>

                      <div className="chat-agent-turn">
                        <div className="chat-agent-meta">
                          <CakeStatusSign status={activeThreadStatus} size={14} />
                          <strong>Claude Code (ACP · Home PC)</strong>
                          <span>·</span>
                          <span>Build mode</span>
                        </div>

                        <div className="tool-step-line">
                          <span>run_tests · pnpm --filter @cake/worker test</span>
                          <span className="diff-pill">
                            <span className="diff-pill__add">+42</span>
                            <span className="diff-pill__del">-8</span>
                          </span>
                        </div>

                        <p className="chat-markdown">
                          Added canonical payload hashing in <code>approvalGate.ts</code> so
                          replayed or mutated arguments fail before reaching <code>pi-env</code>.
                          All 18 worker invariant tests passed.
                        </p>

                        <div
                          className={`approval-card ${approval !== 'pending' ? 'approval-card--resolved' : ''}`}
                        >
                          <div className="approval-card__head">
                            <span className="approval-card__title">
                              <CakeStatusSign status={activeThreadStatus} size={14} />
                              <span>
                                {approval === 'pending'
                                  ? 'Run this on Home PC?'
                                  : approval === 'allowed'
                                    ? 'Allowed once on Home PC'
                                    : 'Denied on Home PC'}
                              </span>
                            </span>
                            <span className="approval-card__hash">callHash: 8f3a…c91b</span>
                          </div>

                          <pre className="approval-card__cmd">
                            git commit -m &quot;worker: bind exact callHash to approval token&quot;
                          </pre>

                          {approval === 'pending' && (
                            <div className="approval-card__actions">
                              <button
                                type="button"
                                className="btn btn--sm btn--primary"
                                onClick={() => setApproval('allowed')}
                              >
                                Allow once
                              </button>
                              <button
                                type="button"
                                className="btn btn--sm btn--outline"
                                onClick={() => setApproval('denied')}
                              >
                                Deny
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="composer-mock">
                      <span>What needs doing?</span>
                      <span>Ask · Plan · Build</span>
                    </div>
                  </div>

                  {inspectorOpen && (
                    <aside className="desktop-inspector" aria-label="Right inspector sidebar">
                      <div className="inspector-tabs" role="tablist" aria-label="Inspector views">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={inspectorTab === 'live'}
                          className={`inspector-tab ${inspectorTab === 'live' ? 'inspector-tab--active' : ''}`}
                          onClick={() => setInspectorTab('live')}
                        >
                          Live
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={inspectorTab === 'files'}
                          className={`inspector-tab ${inspectorTab === 'files' ? 'inspector-tab--active' : ''}`}
                          onClick={() => setInspectorTab('files')}
                        >
                          Files (+42 -8)
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={inspectorTab === 'agents'}
                          className={`inspector-tab ${inspectorTab === 'agents' ? 'inspector-tab--active' : ''}`}
                          onClick={() => setInspectorTab('agents')}
                        >
                          Agents
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={inspectorTab === 'context'}
                          className={`inspector-tab ${inspectorTab === 'context' ? 'inspector-tab--active' : ''}`}
                          onClick={() => setInspectorTab('context')}
                        >
                          Context
                        </button>
                      </div>

                      <div className="inspector-body">
                        {inspectorTab === 'live' && (
                          <>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">Worker</span>
                              <span className="inspector-kv__val">home-pc · Ed25519</span>
                            </div>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">Shadow snapshot</span>
                              <span className="inspector-kv__val">turn-07 ready</span>
                            </div>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">Browser / GUI</span>
                              <span className="inspector-kv__val">Off</span>
                            </div>
                          </>
                        )}

                        {inspectorTab === 'files' && (
                          <>
                            {INSPECTOR_FILES.map((file) => (
                              <div key={file.path} className="inspector-file-row">
                                <span>{file.path.split('/').pop()}</span>
                                <span className="diff-pill">
                                  <span className="diff-pill__add">+{file.added}</span>
                                  <span className="diff-pill__del">-{file.removed}</span>
                                </span>
                              </div>
                            ))}
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">Shadow git</span>
                              <span className="inspector-kv__val">Undo-first ready</span>
                            </div>
                          </>
                        )}

                        {inspectorTab === 'agents' && (
                          <>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">Claude Code (ACP)</span>
                              <span className="inspector-kv__val">$0.031</span>
                            </div>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">DeepSeek V4.1 Flash</span>
                              <span className="inspector-kv__val">$0.004</span>
                            </div>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">OpenCode Go pool</span>
                              <span className="inspector-kv__val">62% used</span>
                            </div>
                          </>
                        )}

                        {inspectorTab === 'context' && (
                          <>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">KV prompt cache</span>
                              <span className="inspector-kv__val">92% hit</span>
                            </div>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">Lesson budget</span>
                              <span className="inspector-kv__val">340 / 500 tok</span>
                            </div>
                            <div className="inspector-kv">
                              <span className="inspector-kv__label">Evidence IDs</span>
                              <span className="inspector-kv__val">chk_18 · obs_4</span>
                            </div>
                          </>
                        )}
                      </div>
                    </aside>
                  )}
                </div>

                <div className="running-strip">
                  <div className="running-strip__info">
                    <CakeStatusSign status={subagentStatus} size={14} />
                    <span>
                      {pausedAll
                        ? 'Everything is paused, on every device'
                        : '2 active · Home PC (Claude Code) & VPS audit (OpenCode Go)'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="pause-all-btn"
                    onClick={() => setPausedAll((prev) => !prev)}
                  >
                    {pausedAll ? <PlayIcon size={14} /> : <PauseIcon size={14} />}
                    <span>{pausedAll ? 'Resume' : 'Pause All'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeSurface === 'phone' && (
            <div className="showcase-stage phone-stage-wrap" key="phone">
              <div className="phone-frame" aria-label="Cake on a phone, with example data">
                <div className="phone-statusbar">
                  <span>9:41</span>
                  <span>cake.example.com · PWA</span>
                </div>

                <div className="phone-header">
                  <div>
                    <div className="phone-header__title">fix/approval-hash-replay</div>
                    <div className="phone-header__sub">Home PC · Claude Code (ACP)</div>
                  </div>
                  <CakeStatusSign status={activeThreadStatus} size={16} />
                </div>

                <div className="phone-content">
                  <div className="tool-step-line">
                    <span>18 worker checks passed</span>
                    <span className="diff-pill">
                      <span className="diff-pill__add">+42</span>
                      <span className="diff-pill__del">-8</span>
                    </span>
                  </div>

                  <div
                    className={`approval-card ${approval !== 'pending' ? 'approval-card--resolved' : ''}`}
                  >
                    <div className="approval-card__head">
                      <span className="approval-card__title">
                        <CakeStatusSign status={activeThreadStatus} size={14} />
                        <span>
                          {approval === 'pending'
                            ? 'Run this on Home PC?'
                            : approval === 'allowed'
                              ? 'Allowed once on Home PC'
                              : 'Denied on Home PC'}
                        </span>
                      </span>
                    </div>
                    <div className="approval-card__hash">callHash: 8f3a…c91b</div>
                    <pre className="approval-card__cmd">
                      git commit -m &quot;worker: bind exact callHash&quot;
                    </pre>

                    {approval === 'pending' && (
                      <div className="approval-card__actions">
                        <button
                          type="button"
                          className="btn btn--primary phone-touch-btn"
                          onClick={() => setApproval('allowed')}
                        >
                          Allow once
                        </button>
                        <button
                          type="button"
                          className="btn btn--outline phone-touch-btn"
                          onClick={() => setApproval('denied')}
                        >
                          Deny
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="running-strip">
                  <div className="running-strip__info">
                    <CakeStatusSign status={subagentStatus} size={14} />
                    <span>{pausedAll ? 'Paused on all devices' : '1 audit running'}</span>
                  </div>
                  <button
                    type="button"
                    className="pause-all-btn"
                    onClick={() => setPausedAll((prev) => !prev)}
                  >
                    {pausedAll ? <PlayIcon size={14} /> : <PauseIcon size={14} />}
                    <span>{pausedAll ? 'Resume' : 'Pause All'}</span>
                  </button>
                </div>

                <nav className="phone-nav" aria-label="Phone navigation">
                  <span className="phone-nav__item">Start</span>
                  <span className="phone-nav__item phone-nav__item--active">Chat</span>
                  <span className="phone-nav__item">Changes</span>
                  <span className="phone-nav__item">Environments</span>
                  <span className="phone-nav__item">Learning</span>
                </nav>
              </div>

              <div className="phone-aside-notes">
                <div className="phone-aside-card">
                  <h3>The same Cake, in your pocket</h3>
                  <p>
                    Your phone gets a notification when an agent needs you. You see the exact command and
                    allow it or say no.
                  </p>
                </div>
                <div className="phone-aside-card">
                  <h3>Pause All is always there</h3>
                  <p>
                    One button stops every agent on every machine, and it stays within reach on every
                    screen.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeSurface === 'tui' && (
            <div className="showcase-stage" key="tui">
              <div className="tui-frame" aria-label="Cake in the terminal, with example data">
                <div className="tui-topbar">
                  <span>psmux · session: cake-main · layout: main-vertical (60/40)</span>
                  <span>hub: wss://cake.example.com</span>
                </div>

                <div className="tui-panes">
                  <div className="tui-pane-main">
                    <div>
                      <div className="tui-pane-label">
                        <strong>[0] cake · fix/approval-hash-replay</strong>
                        <span className="tui-accent">
                          {pausedAll ? 'PAUSED' : 'claude-agent-acp · Home PC'}
                        </span>
                      </div>
                      <pre className="tui-log">
{`
> Bind approval replay tokens to exact command SHA-256 hashes.

  [tool] read_file packages/worker/src/approvalGate.ts
  [tool] run_tests pnpm --filter @cake/worker test  `}
                        <span className="tui-green">+42 -8 · 18/18 passed</span>
{`

  `}
                        <span className="tui-rose">
                          {approval === 'pending'
                            ? '◆ [Needs you] Allow once: git commit (callHash 8f3a…c91b) [y/N]'
                            : approval === 'allowed'
                              ? '● [Allowed] git commit committed on shadow-checked tree'
                              : '◇ [Denied] command aborted before pi-env spawn'}
                        </span>
                      </pre>
                    </div>

                    <div className="tui-muted">
                      cake&gt; type message, /verify, /move, or press Alt+P to pause all
                    </div>
                  </div>

                  <div className="tui-pane-right">
                    <div className="tui-mini-pane">
                      <div className="tui-pane-label">
                        <strong>[1] cake --mini · sec-audit</strong>
                        <span className={pausedAll ? 'tui-muted' : 'tui-green'}>
                          {pausedAll ? 'paused' : 'running'}
                        </span>
                      </div>
                      <pre className="tui-log">
{`model: DeepSeek V4.1 Flash · $0.004
pool : OpenCode Go
scan : 48 files · 0 leaked secrets
check: HKDF salt & callHash verified`}
                      </pre>
                    </div>

                    <div className="tui-mini-pane">
                      <div className="tui-pane-label">
                        <strong>[2] cake --mini · recipe-import</strong>
                        <span className={pausedAll ? 'tui-muted' : 'tui-green'}>
                          {pausedAll ? 'paused' : 'running'}
                        </span>
                      </div>
                      <pre className="tui-log">
{`model: DeepSeek V4.1 Flash · $0.004
repo : recipe-box
check: 14/14 import tests passed
time : 2m 14s`}
                      </pre>
                    </div>
                  </div>
                </div>

                <div className="tui-footer">
                  <span>
                    [1] cake main (60%) · [2-3] --mini subagents (40%) · state synced with Desktop
                    &amp; Phone
                  </span>
                  <button
                    type="button"
                    className="tui-key-btn"
                    onClick={() => setPausedAll((prev) => !prev)}
                  >
                    <span className="tui-accent">Alt+P</span>
                    <span>{pausedAll ? 'Resume All' : 'Pause All'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
          <p className="example-note">
            A demo with example data. The names, prices and usage numbers are made up.
          </p>
        </div>
      </div>
    </section>
  );
}
