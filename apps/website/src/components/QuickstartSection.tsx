'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { QUICKSTART_TABS } from '../data/showcaseData.ts';
import { CheckIcon, CopyIcon } from './Icons.tsx';

export function QuickstartSection() {
  const [activeTabId, setActiveTabId] = useState<string>(QUICKSTART_TABS[0]?.id ?? 'vps');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeTab =
    QUICKSTART_TABS.find((tab) => tab.id === activeTabId) ?? QUICKSTART_TABS[0];

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const handleCopy = async () => {
    if (!activeTab) return;
    try {
      await navigator.clipboard.writeText(activeTab.command);
      setCopiedId(activeTab.id);
    } catch {
      setCopiedId(null);
    }
  };

  if (!activeTab) return null;

  const isCopied = copiedId === activeTab.id;

  return (
    <section id="deploy" className="band band--alt">
      <div className="site-container">
        <div className="section-header">
          <span className="section-kicker">Set up a server</span>
          <h2 className="section-title">Run Cake yourself</h2>
          <p className="section-lead">
            You need a bit of command line for this part. The{' '}
            <Link href="/docs/server/">server guide</Link> goes through it step by step.
          </p>
        </div>

        <div className="quickstart-card">
          <div className="quickstart-bar">
            <div className="quickstart-tabs" role="tablist" aria-label="Where to run Cake">
              {QUICKSTART_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={tab.id === activeTab.id}
                  className={`quickstart-tab ${tab.id === activeTab.id ? 'quickstart-tab--active' : ''}`}
                  onClick={() => setActiveTabId(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`copy-btn ${isCopied ? 'copy-btn--done' : ''}`}
              onClick={() => void handleCopy()}
              aria-label={`Copy ${activeTab.label} commands`}
            >
              {isCopied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              <span>{isCopied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>

          <div className="quickstart-body">
            <pre className="quickstart-pre">
              <code>{activeTab.command}</code>
            </pre>
            <p className="quickstart-note">{activeTab.note}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
