import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactRecord, PublicShareView, ThreadEvent } from '@cake/shared';
import { formatDurationMs } from '../lib/format.ts';
import {
  ApiError,
  connectPublicShareStream,
  getPublicShare,
  sendPublicShareMessage,
} from '../api/client.ts';
import { ArtifactCard } from './ArtifactCard.tsx';
import { ArtifactPanel } from './ArtifactPanel.tsx';
import { BrandMark } from './BrandMark.tsx';
import {
  formatAuthorLabel,
  formatToolVerb,
  ProseBlock,
  summarizeToolTarget,
} from './chatTimelineShared.tsx';
import { SendIcon } from './NavIcons.tsx';

export interface PublicSharePageProps {
  token: string;
}

type PublicTimelineItem =
  | { kind: 'user'; key: string; text: string; authorName?: string | undefined }
  | { kind: 'thought'; key: string; text: string; durationMs?: number | undefined }
  | {
      kind: 'tool';
      key: string;
      callId: string;
      toolName: string;
      argsJson: string;
      output?: string | undefined;
      liveOutput?: string | undefined;
      isError?: boolean | undefined;
      durationMs?: number | undefined;
    }
  | { kind: 'assistant'; key: string; text: string }
  | { kind: 'artifact'; key: string; artifactId: string }
  | { kind: 'notice'; key: string; message: string; level: 'info' | 'error' };

function getStoredGuestName(token: string): string {
  try {
    return window.sessionStorage.getItem(`cake.guestName:${token}`) ?? '';
  } catch {
    return '';
  }
}

function storeGuestName(token: string, name: string): void {
  try {
    window.sessionStorage.setItem(`cake.guestName:${token}`, name);
  } catch {
    // Ignore storage errors in private browsing.
  }
}

function mergePublicEvent(existing: ThreadEvent[], incoming: ThreadEvent): ThreadEvent[] {
  if (incoming.seq <= 0) {
    if (incoming.type === 'assistant_delta') {
      const hasFinal = existing.some(
        (e) =>
          e.seq > 0 &&
          e.type === 'assistant_message' &&
          e.payload.messageId === incoming.payload.messageId,
      );
      if (hasFinal) {
        return existing;
      }
      const existingIdx = existing.findIndex(
        (e) =>
          e.seq <= 0 &&
          e.type === 'assistant_delta' &&
          e.payload.messageId === incoming.payload.messageId,
      );
      if (existingIdx !== -1) {
        const prev = existing[existingIdx];
        if (prev && prev.type === 'assistant_delta') {
          const next = [...existing];
          next[existingIdx] = {
            ...prev,
            timestamp: incoming.timestamp,
            payload: {
              ...prev.payload,
              delta: prev.payload.delta + incoming.payload.delta,
            },
          };
          return next;
        }
      }
    } else if (incoming.type === 'tool_output_delta') {
      const hasResult = existing.some(
        (e) =>
          e.seq > 0 &&
          e.type === 'tool_result' &&
          e.payload.callId === incoming.payload.toolCallId,
      );
      if (hasResult) {
        return existing;
      }
      const existingIdx = existing.findIndex(
        (e) =>
          e.seq <= 0 &&
          e.type === 'tool_output_delta' &&
          e.payload.toolCallId === incoming.payload.toolCallId,
      );
      if (existingIdx !== -1) {
        const prev = existing[existingIdx];
        if (prev && prev.type === 'tool_output_delta') {
          const next = [...existing];
          next[existingIdx] = {
            ...prev,
            timestamp: incoming.timestamp,
            payload: {
              ...prev.payload,
              chunk: prev.payload.chunk + incoming.payload.chunk,
            },
          };
          return next;
        }
      }
    }
    return [...existing, incoming];
  }

  const persisted = existing.filter((e) => e.seq > 0);
  if (persisted.some((e) => e.seq === incoming.seq)) {
    return existing;
  }
  persisted.push(incoming);
  persisted.sort((a, b) => a.seq - b.seq);

  const ephemeral = existing.filter((e) => {
    if (e.seq > 0) {
      return false;
    }
    if (incoming.type === 'assistant_message' && e.type === 'assistant_delta') {
      return e.payload.messageId !== incoming.payload.messageId;
    }
    if (
      (incoming.type === 'run_completed' ||
        incoming.type === 'run_failed' ||
        incoming.type === 'run_paused') &&
      (e.type === 'assistant_delta' || e.type === 'tool_output_delta')
    ) {
      return e.payload.runId !== incoming.payload.runId;
    }
    if (incoming.type === 'tool_result' && e.type === 'tool_output_delta') {
      return e.payload.toolCallId !== incoming.payload.callId;
    }
    return true;
  });

  return [...persisted, ...ephemeral];
}

function applyArtifactEvent(
  current: ArtifactRecord[],
  event: Extract<ThreadEvent, { type: 'artifact_emitted' }>,
): ArtifactRecord[] {
  const { artifactId, title, kind, sourceLabel, version, mimeType, content, mcpAppUri } =
    event.payload;
  const existing = current.find((a) => a.id === artifactId);
  if (!existing) {
    return [
      ...current,
      {
        id: artifactId,
        threadId: event.threadId,
        userId: '',
        title,
        kind,
        sourceLabel,
        mcpAppUri: mcpAppUri ?? null,
        latestVersion: version,
        versions: [{ version, content, mimeType, createdAt: event.timestamp }],
        createdAt: event.timestamp,
        updatedAt: event.timestamp,
      },
    ];
  }
  const hasVer = existing.versions.some((v) => v.version === version);
  const nextVersions = hasVer
    ? existing.versions
    : [...existing.versions, { version, content, mimeType, createdAt: event.timestamp }];
  return current.map((a) =>
    a.id === artifactId
      ? {
          ...a,
          title,
          kind,
          sourceLabel,
          mcpAppUri: mcpAppUri ?? a.mcpAppUri,
          latestVersion: Math.max(a.latestVersion, version),
          versions: nextVersions,
          updatedAt: event.timestamp,
        }
      : a,
  );
}

/**
 * Guest view at `/s/:token` — works without owner login.
 * Never exposes mode switch, YOLO toggle, approvals, environments, or settings.
 */
export function PublicSharePage({ token }: PublicSharePageProps) {
  const [view, setView] = useState<PublicShareView | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [displayName, setDisplayName] = useState<string>(() => getStoredGuestName(token));
  const [nameConfirmed, setNameConfirmed] = useState<boolean>(() =>
    Boolean(getStoredGuestName(token).trim()),
  );
  const [messageDraft, setMessageDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const latestSeqRef = useRef(0);

  const fetchShare = useCallback(async (): Promise<void> => {
    try {
      const data = await getPublicShare(token);
      setView(data);
      setUnavailable(false);
      setLoadError(null);
      for (const ev of data.events) {
        if (ev.seq > latestSeqRef.current) {
          latestSeqRef.current = ev.seq;
        }
      }
      if (data.targetType === 'artifact' && data.activeArtifact && data.scope.artifacts) {
        setOpenArtifactId(data.activeArtifact.id);
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
        setUnavailable(true);
        setView(null);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Could not load shared session.');
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    setLoading(true);
    setUnavailable(false);
    latestSeqRef.current = 0;
    void fetchShare();
  }, [fetchShare]);

  useEffect(() => {
    if (!view || unavailable) {
      return;
    }
    const disconnect = connectPublicShareStream({
      token,
      afterSeq: latestSeqRef.current,
      onEvent: (event) => {
        if (event.seq > latestSeqRef.current) {
          latestSeqRef.current = event.seq;
        }
        setView((prev) => {
          if (!prev) return prev;
          const nextEvents = mergePublicEvent(prev.events, event);
          const nextArtifacts =
            event.type === 'artifact_emitted'
              ? applyArtifactEvent(prev.artifacts, event)
              : prev.artifacts;
          return {
            ...prev,
            events: nextEvents,
            artifacts: nextArtifacts,
          };
        });
      },
      onParticipantsUpdated: (participants) => {
        setView((prev) => (prev ? { ...prev, participants } : prev));
      },
      onShareUpdated: (patch) => {
        setView((prev) =>
          prev
            ? {
                ...prev,
                ...(patch.mode ? { mode: patch.mode } : {}),
                ...(patch.scope ? { scope: patch.scope } : {}),
                ...(patch.title ? { title: patch.title } : {}),
              }
            : prev,
        );
      },
      onShareRevoked: () => {
        setUnavailable(true);
        setView(null);
      },
      onCatchUp: () => {
        void fetchShare();
      },
    });
    return disconnect;
  }, [token, Boolean(view), unavailable, fetchShare]);

  const artifactsById = useMemo(() => {
    const map = new Map<string, ArtifactRecord>();
    if (!view) return map;
    for (const art of view.artifacts) {
      map.set(art.id, art);
    }
    if (view.activeArtifact && !map.has(view.activeArtifact.id)) {
      map.set(view.activeArtifact.id, view.activeArtifact);
    }
    return map;
  }, [view]);

  const { items, unlinkedArtifacts } = useMemo(() => {
    if (!view) {
      return { items: [] as PublicTimelineItem[], unlinkedArtifacts: [] as ArtifactRecord[] };
    }
    const built: PublicTimelineItem[] = [];
    const assistantByMessageId = new Map<string, number>();
    const toolByCallId = new Map<string, number>();
    const artifactItemIdxById = new Map<string, number>();

    for (const ev of view.events) {
      switch (ev.type) {
        case 'user_message':
          built.push({
            kind: 'user',
            key: `u-${ev.seq}`,
            text: ev.payload.text,
            authorName: ev.payload.authorName,
          });
          break;
        case 'thought':
          built.push({
            kind: 'thought',
            key: `th-${ev.seq}`,
            text: ev.payload.text,
            durationMs: ev.payload.durationMs,
          });
          break;
        case 'tool_call':
          if (!view.scope.toolCalls) break;
          toolByCallId.set(ev.payload.callId, built.length);
          built.push({
            kind: 'tool',
            key: `tc-${ev.payload.callId}-${ev.seq}`,
            callId: ev.payload.callId,
            toolName: ev.payload.toolName,
            argsJson: ev.payload.argsJson,
          });
          break;
        case 'tool_output_delta': {
          if (!view.scope.toolCalls) break;
          const idx = toolByCallId.get(ev.payload.toolCallId);
          if (idx !== undefined) {
            const item = built[idx];
            if (item && item.kind === 'tool' && item.output === undefined) {
              built[idx] = {
                ...item,
                liveOutput: (item.liveOutput ?? '') + ev.payload.chunk,
              };
            }
          }
          break;
        }
        case 'tool_result': {
          if (!view.scope.toolCalls) break;
          const idx = toolByCallId.get(ev.payload.callId);
          if (idx !== undefined) {
            const item = built[idx];
            if (item && item.kind === 'tool') {
              built[idx] = {
                ...item,
                output: ev.payload.output,
                isError: ev.payload.isError,
                durationMs: ev.payload.durationMs,
              };
            }
          } else {
            built.push({
              kind: 'tool',
              key: `tr-${ev.payload.callId}-${ev.seq}`,
              callId: ev.payload.callId,
              toolName: ev.payload.toolName,
              argsJson: '',
              output: ev.payload.output,
              isError: ev.payload.isError,
              durationMs: ev.payload.durationMs,
            });
          }
          break;
        }
        case 'assistant_delta': {
          const idx = assistantByMessageId.get(ev.payload.messageId);
          if (idx !== undefined) {
            const item = built[idx];
            if (item && item.kind === 'assistant') {
              built[idx] = { ...item, text: item.text + ev.payload.delta };
            }
          } else {
            assistantByMessageId.set(ev.payload.messageId, built.length);
            built.push({
              kind: 'assistant',
              key: `am-${ev.payload.messageId}`,
              text: ev.payload.delta,
            });
          }
          break;
        }
        case 'assistant_message': {
          const idx = assistantByMessageId.get(ev.payload.messageId);
          if (idx !== undefined) {
            const item = built[idx];
            if (item && item.kind === 'assistant') {
              built[idx] = { ...item, text: ev.payload.text };
            }
          } else {
            assistantByMessageId.set(ev.payload.messageId, built.length);
            built.push({
              kind: 'assistant',
              key: `am-${ev.payload.messageId}`,
              text: ev.payload.text,
            });
          }
          break;
        }
        case 'artifact_emitted': {
          if (!view.scope.artifacts) break;
          if (!artifactItemIdxById.has(ev.payload.artifactId)) {
            artifactItemIdxById.set(ev.payload.artifactId, built.length);
            built.push({
              kind: 'artifact',
              key: `art-${ev.payload.artifactId}`,
              artifactId: ev.payload.artifactId,
            });
          }
          break;
        }
        case 'guest_notice': {
          built.push({
            kind: 'notice',
            key: `gn-${ev.seq}-${built.length}`,
            message: ev.payload.message,
            level: ev.payload.level === 'error' ? 'error' : 'info',
          });
          break;
        }
        default:
          break;
      }
    }

    const extraArtifacts: ArtifactRecord[] = [];
    if (view.scope.artifacts) {
      for (const art of artifactsById.values()) {
        if (!artifactItemIdxById.has(art.id)) {
          extraArtifacts.push(art);
        }
      }
    }

    return { items: built, unlinkedArtifacts: extraArtifacts };
  }, [view, artifactsById]);

  const latestEventSeq = view?.events.reduce((max, ev) => (ev.seq > max ? ev.seq : max), 0) ?? 0;
  const lastTimelineItem = items[items.length - 1];
  const lastItemTextLength =
    lastTimelineItem && 'text' in lastTimelineItem ? lastTimelineItem.text.length : 0;
  const liveToolChars = items.reduce(
    (sum, it) => (it.kind === 'tool' && it.liveOutput ? sum + it.liveOutput.length : sum),
    0,
  );

  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (dist < 180) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items.length, latestEventSeq, lastItemTextLength, liveToolChars]);

  const handleConfirmName = (): void => {
    const trimmed = displayName.trim();
    if (!trimmed) return;
    storeGuestName(token, trimmed);
    setDisplayName(trimmed);
    setNameConfirmed(true);
  };

  const handleSend = async (): Promise<void> => {
    const trimmedName = displayName.trim();
    const trimmedText = messageDraft.trim();
    if (!trimmedName || !trimmedText || sending) {
      return;
    }
    setSending(true);
    setSendError(null);
    storeGuestName(token, trimmedName);
    setNameConfirmed(true);
    try {
      await sendPublicShareMessage(token, {
        displayName: trimmedName,
        text: trimmedText,
      });
      setMessageDraft('');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
        setUnavailable(true);
        setView(null);
      } else {
        setSendError(err instanceof Error ? err.message : 'Could not send message.');
      }
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return (
      <main className="auth-page" aria-busy="true">
        <div className="auth-card">
          <BrandMark />
          <p className="settings-row__desc" style={{ margin: 0 }}>
            Opening shared session…
          </p>
        </div>
      </main>
    );
  }

  if (unavailable || !view) {
    return (
      <main className="auth-page">
        <div className="auth-card">
          <BrandMark />
          <div className="auth-box">
            <h1 className="empty-state__title" style={{ margin: 0 }}>
              This link is no longer available.
            </h1>
            <p className="empty-state__body" style={{ margin: 0 }}>
              {loadError ??
                'The owner may have revoked or expired this share link.'}
            </p>
          </div>
        </div>
      </main>
    );
  }

  const openArtifact =
    view.scope.artifacts && openArtifactId ? (artifactsById.get(openArtifactId) ?? null) : null;

  return (
    <div className="public-share-shell">
      <header className="screen-header public-share-header">
        <BrandMark showWord={false} />
        <div className="public-share-header__titles">
          <h1 className="screen-header__title">{view.title}</h1>
          <span className="public-share-header__owner">Shared by {view.ownerName}</span>
        </div>
        <div className="screen-header__actions">
          <span className="header-pill">
            {view.mode === 'collaborate' ? 'Collaborative session' : 'View only'}
          </span>
        </div>
      </header>

      <div className="chat-split-body">
        <section className="chat-split-main">
          <div className="chat-timeline-scroll" ref={timelineRef}>
            <div className="chat-timeline">
              {items.length === 0 && unlinkedArtifacts.length === 0 && (
                <p className="settings-row__desc" style={{ margin: 0 }}>
                  No messages shared yet.
                </p>
              )}

              {items.map((item) => {
                if (item.kind === 'user') {
                  const author = formatAuthorLabel(item.authorName);
                  return (
                    <div key={item.key} className="chat-bubble-wrap">
                      {author.label && (
                        <div className="chat-bubble-author">{author.label}</div>
                      )}
                      <div className="chat-bubble-user">{item.text}</div>
                    </div>
                  );
                }

                if (item.kind === 'thought') {
                  const isOpen = Boolean(expandedThoughts[item.key]);
                  const label = item.durationMs
                    ? `Thought for ${Math.max(1, Math.round(item.durationMs / 1000))}s`
                    : 'Thought';
                  return (
                    <div key={item.key}>
                      <button
                        type="button"
                        className="chat-thought-toggle"
                        aria-expanded={isOpen}
                        onClick={() =>
                          setExpandedThoughts((prev) => ({
                            ...prev,
                            [item.key]: !prev[item.key],
                          }))
                        }
                      >
                        <span>{label}</span>
                        <span>{isOpen ? '▴' : '▾'}</span>
                      </button>
                      {isOpen && <div className="chat-thought-body">{item.text}</div>}
                    </div>
                  );
                }

                if (item.kind === 'tool') {
                  const verb = formatToolVerb(item.toolName);
                  const target = summarizeToolTarget(item.argsJson);
                  const isPending = item.output === undefined;
                  const isExpanded = Boolean(expandedTools[item.key]);
                  const hasLiveOutput = isPending && Boolean(item.liveOutput);
                  const displayOutput = item.output ?? item.liveOutput;
                  return (
                    <div key={item.key}>
                      <div className="tool-row">
                        <span className="tool-row__verb">{verb}</span>
                        <code className="tool-row__target">{target}</code>
                        <span className="tool-row__right">
                          {isPending ? (
                            <span>Running</span>
                          ) : item.isError ? (
                            <span style={{ color: 'var(--cake-removed)' }}>Failed</span>
                          ) : item.durationMs !== undefined ? (
                            <span>{formatDurationMs(item.durationMs)}</span>
                          ) : (
                            <span>Done</span>
                          )}
                          {item.output !== undefined && item.output.trim() !== '' && (
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              style={{ height: '26px', padding: '0 8px' }}
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedTools((prev) => ({
                                  ...prev,
                                  [item.key]: !prev[item.key],
                                }))
                              }
                            >
                              {isExpanded ? 'Hide' : 'Output'}
                            </button>
                          )}
                        </span>
                      </div>
                      {(hasLiveOutput || (isExpanded && item.output !== undefined)) &&
                        displayOutput !== undefined && (
                          <pre
                            className={
                              hasLiveOutput
                                ? 'tool-output-box tool-output-box--live'
                                : 'tool-output-box'
                            }
                          >
                            {displayOutput}
                          </pre>
                        )}
                    </div>
                  );
                }

                if (item.kind === 'assistant') {
                  return <ProseBlock key={item.key} text={item.text} />;
                }

                if (item.kind === 'notice') {
                  return (
                    <div
                      key={item.key}
                      role={item.level === 'error' ? 'alert' : 'status'}
                      className={
                        item.level === 'error'
                          ? 'public-guest-notice public-guest-notice--error'
                          : 'public-guest-notice'
                      }
                    >
                      {item.message}
                    </div>
                  );
                }

                if (item.kind === 'artifact') {
                  const art = artifactsById.get(item.artifactId);
                  if (!art) return null;
                  return (
                    <ArtifactCard
                      key={item.key}
                      artifact={art}
                      onOpen={(id) => setOpenArtifactId(id)}
                    />
                  );
                }

                return null;
              })}

              {unlinkedArtifacts.map((art) => (
                <ArtifactCard
                  key={`extra-${art.id}`}
                  artifact={art}
                  onOpen={(id) => setOpenArtifactId(id)}
                />
              ))}
            </div>
          </div>

          <div className="chat-composer-dock">
            <div className="chat-composer-inner">
              {view.mode === 'collaborate' ? (
                <>
                  {sendError && (
                    <div className="auth-error" role="alert">
                      {sendError}
                    </div>
                  )}
                  {!nameConfirmed ? (
                    <form
                      className="public-guest-name-card"
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleConfirmName();
                      }}
                    >
                      <label htmlFor="guest-name-input" className="public-guest-name-card__label">
                        Enter your name to join this conversation
                      </label>
                      <div className="public-guest-name-card__row">
                        <input
                          id="guest-name-input"
                          type="text"
                          className="cake-input"
                          placeholder="Your display name (e.g. Mia)"
                          maxLength={40}
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="cake-btn cake-btn--primary"
                          disabled={!displayName.trim()}
                        >
                          Join session
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="composer">
                      <textarea
                        className="composer__textarea"
                        aria-label={`Write as ${displayName}`}
                        placeholder={`Write to ${view.ownerName} and Cake as ${displayName}`}
                        rows={1}
                        value={messageDraft}
                        onChange={(e) => setMessageDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void handleSend();
                          }
                        }}
                      />
                      <div className="composer__bar">
                        <span className="public-guest-identity">
                          Posting as <strong>{displayName}</strong>
                        </span>
                        <button
                          type="button"
                          className="cake-btn cake-btn--sm"
                          onClick={() => setNameConfirmed(false)}
                        >
                          Change name
                        </button>
                        <button
                          type="button"
                          className="composer__send"
                          aria-label="Send"
                          disabled={sending || !messageDraft.trim()}
                          onClick={() => {
                            void handleSend();
                          }}
                        >
                          <SendIcon />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className="public-share-readonly-note">
                  View-only session shared by {view.ownerName}.
                </p>
              )}
            </div>
          </div>
        </section>

        {openArtifact && (
          <ArtifactPanel
            artifact={openArtifact}
            onClose={() => setOpenArtifactId(null)}
          />
        )}
      </div>
    </div>
  );
}
