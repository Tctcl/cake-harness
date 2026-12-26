'use client';
import { useState } from 'react';
import {
  CODING_CLIS,
  INSTANCE_PROFILES,
  TOPOLOGY_NODES,
  VERIFICATION_TIERS,
  type InstanceProfileId,
  type TopologyNodeId,
} from '../data/showcaseData.ts';
import { useT } from './Language.tsx';

export function ArchitectureSection() {
  const t = useT();
  const [selectedNode, setSelectedNode] = useState<TopologyNodeId>('workers');
  const [activeTierIndex, setActiveTierIndex] = useState<number>(0);
  const [profileId, setProfileId] = useState<InstanceProfileId>('personal');

  const nodeInfo = TOPOLOGY_NODES[selectedNode];
  const activeTier = VERIFICATION_TIERS[activeTierIndex] ?? VERIFICATION_TIERS[0];
  const profile = INSTANCE_PROFILES[profileId];

  const getStroke = (id: TopologyNodeId) =>
    selectedNode === id ? 'var(--cake-amber)' : 'var(--cake-line-strong)';

  return (
    <section id="architecture" className="band band--alt">
      <div className="site-container">
        <div className="section-header">
          <span className="section-kicker">{t('How it works')}</span>
          <h2 className="section-title">{t('One server in the middle. Your machines do the work.')}</h2>
          <p className="section-lead">
            {t('Your Cake server is always on and keeps your chats. Your PC and other machines connect out to it, so you don\'t open a port at home. Select a box to read more.')}
          </p>
        </div>

        <div className="topology-card">
          <svg
            className="topology-svg"
            viewBox="0 0 960 270"
            role="img"
            aria-label={t('Diagram: your devices and your machines both connect to your Cake server, which can use other tools over MCP')}
          >
            {/* Connection lines */}
            <path
              d="M250 135 H352"
              stroke={selectedNode === 'clients' || selectedNode === 'hub' ? 'var(--cake-amber)' : 'var(--cake-line-strong)'}
              strokeWidth="2"
              strokeDasharray="5 5"
              fill="none"
            />
            <path
              d="M608 112 C655 112 655 78 700 78"
              stroke={selectedNode === 'workers' || selectedNode === 'hub' ? 'var(--cake-amber)' : 'var(--cake-line-strong)'}
              strokeWidth="2"
              fill="none"
            />
            <path
              d="M608 158 C655 158 655 196 700 196"
              stroke={selectedNode === 'mcp' || selectedNode === 'hub' ? 'var(--cake-amber)' : 'var(--cake-line-strong)'}
              strokeWidth="2"
              strokeDasharray="4 4"
              fill="none"
            />

            {/* Directional pills on lines */}
            <text
              x="301"
              y="122"
              textAnchor="middle"
              fill="var(--cake-ink-muted)"
              fontSize="11"
              fontFamily="var(--cake-font-code)"
            >
              {t('HTTPS')}
            </text>
            <text
              x="654"
              y="66"
              textAnchor="middle"
              fill="var(--cake-amber)"
              fontSize="11"
              fontFamily="var(--cake-font-code)"
            >
              {t('connects out')}
            </text>
            <text
              x="654"
              y="214"
              textAnchor="middle"
              fill="var(--cake-ink-muted)"
              fontSize="11"
              fontFamily="var(--cake-font-code)"
            >
              {t('MCP')}
            </text>

            {/* Node 1: Clients */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label={t('About the desktop, phone and terminal apps')}
              onClick={() => setSelectedNode('clients')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedNode('clients');
                }
              }}
            >
              <rect
                x="16"
                y="62"
                width="234"
                height="146"
                rx="14"
                fill="var(--cake-surface-low)"
                stroke={getStroke('clients')}
                strokeWidth="1.75"
              />
              <text
                x="36"
                y="94"
                fill="var(--cake-ink)"
                fontSize="15"
                fontWeight="600"
                fontFamily="var(--cake-font-ui)"
              >
                {t('Desktop · Phone · TUI')}
              </text>
              <text
                x="36"
                y="118"
                fill="var(--cake-ink-muted)"
                fontSize="12.5"
                fontFamily="var(--cake-font-ui)"
              >
                {t('The same chats everywhere')}
              </text>
              <rect
                x="36"
                y="138"
                width="194"
                height="48"
                rx="9"
                fill="var(--cake-surface-high)"
                stroke="var(--cake-line)"
              />
              <text
                x="48"
                y="159"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('See and approve')}
              </text>
              <text
                x="48"
                y="176"
                fill="var(--cake-amber)"
                fontSize="11.5"
                fontFamily="var(--cake-font-code)"
              >
                {t('Pause All on each one')}
              </text>
            </g>

            {/* Node 2: 2-Container VPS Hub */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label={t('About your Cake server')}
              onClick={() => setSelectedNode('hub')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedNode('hub');
                }
              }}
            >
              <rect
                x="352"
                y="42"
                width="256"
                height="186"
                rx="14"
                fill="var(--cake-surface-low)"
                stroke={getStroke('hub')}
                strokeWidth="1.75"
              />
              <text
                x="374"
                y="74"
                fill="var(--cake-ink)"
                fontSize="15"
                fontWeight="600"
                fontFamily="var(--cake-font-ui)"
              >
                {t('Your Cake server')}
              </text>
              <text
                x="374"
                y="97"
                fill="var(--cake-ink-muted)"
                fontSize="12.5"
                fontFamily="var(--cake-font-code)"
              >
                {t('Runs in Docker')}
              </text>
              <rect
                x="374"
                y="114"
                width="212"
                height="94"
                rx="9"
                fill="var(--cake-surface-high)"
                stroke="var(--cake-line)"
              />
              <text
                x="388"
                y="138"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('• Accounts by invite')}
              </text>
              <text
                x="388"
                y="160"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('• Your chats and keys')}
              </text>
              <text
                x="388"
                y="182"
                fill="var(--cake-added)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('• Always on')}
              </text>
            </g>

            {/* Node 3: Outbound Workers */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label={t('About your machines')}
              onClick={() => setSelectedNode('workers')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedNode('workers');
                }
              }}
            >
              <rect
                x="700"
                y="16"
                width="244"
                height="118"
                rx="14"
                fill="var(--cake-surface-low)"
                stroke={getStroke('workers')}
                strokeWidth="1.75"
              />
              <text
                x="720"
                y="46"
                fill="var(--cake-ink)"
                fontSize="14.5"
                fontWeight="600"
                fontFamily="var(--cake-font-ui)"
              >
                {t('Your machines')}
              </text>
              <text
                x="720"
                y="68"
                fill="var(--cake-ink-muted)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('Home PC, other servers')}
              </text>
              <text
                x="720"
                y="92"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('Files, shell, 7 coding tools')}
              </text>
              <text
                x="720"
                y="112"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('Browser, if you allow it')}
              </text>
            </g>

            {/* Node 4: Remote HTTP MCP */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label={t('About other tools')}
              onClick={() => setSelectedNode('mcp')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedNode('mcp');
                }
              }}
            >
              <rect
                x="700"
                y="148"
                width="244"
                height="104"
                rx="14"
                fill="var(--cake-surface-low)"
                stroke={getStroke('mcp')}
                strokeWidth="1.75"
              />
              <text
                x="720"
                y="178"
                fill="var(--cake-ink)"
                fontSize="14.5"
                fontWeight="600"
                fontFamily="var(--cake-font-ui)"
              >
                {t('Other tools (MCP)')}
              </text>
              <text
                x="720"
                y="200"
                fill="var(--cake-ink-muted)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('Context7, GitHub')}
              </text>
              <text
                x="720"
                y="224"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                {t('Ghosthands for Android')}
              </text>
            </g>
          </svg>

          <div className="topology-detail">
            <div>
              <div className="topology-detail__title">{t(nodeInfo.title)}</div>
              <div>{t(nodeInfo.summary)}</div>
            </div>
            <span className="topology-detail__meta">{t(nodeInfo.transport)}</span>
          </div>
        </div>

        <div className="bento-grid">
          {/* Card 1: 7 Coding CLIs + Any Open/Local Model */}
          <article className="bento-card bento-card--wide">
            <div className="bento-card__top">
              <span className="bento-card__kicker">{t('01 · Agents and models')}</span>
              <h3 className="bento-card__title">{t('Seven coding tools, or any model you like')}</h3>
              <p className="bento-card__desc">
                {t('Use the coding tools already on your PC from any device, or Cake\'s own agent with a provider key or a model on your own hardware.')}
              </p>
            </div>
            <div className="chip-row">
              {CODING_CLIS.map((cli) => (
                <span key={cli} className="chip">
                  {cli}
                </span>
              ))}
            </div>
          </article>

          {/* Card 2: Live Market & Subscription ROI */}
          <article className="bento-card">
            <div className="bento-card__top">
              <span className="bento-card__kicker">{t('02 · Costs')}</span>
              <h3 className="bento-card__title">{t('See what it costs')}</h3>
              <p className="bento-card__desc">
                {t('Cake compares model prices from public lists and adds up what each run and project cost you.')}
              </p>
            </div>
            <span className="example-tag">{t('Example data')}</span>
            <div className="stat-row">
              <div className="stat-box">
                <span className="stat-box__val">$3.80</span>
                <span className="stat-box__label">{t('Spent this week')}</span>
              </div>
              <div className="stat-box">
                <span className="stat-box__val">42</span>
                <span className="stat-box__label">{t('Runs this week')}</span>
              </div>
            </div>
          </article>

          {/* Card 3: Shadow Git Snapshots & git bundle Move Chat */}
          <article className="bento-card">
            <div className="bento-card__top">
              <span className="bento-card__kicker">{t('03 · Undo')}</span>
              <h3 className="bento-card__title">{t('Go back, or move to another machine')}</h3>
              <p className="bento-card__desc">
                {t('Cake keeps a copy of your files for every Build turn. Undo one change, a file or a whole turn, or move a chat with its open changes to another machine.')}
              </p>
            </div>
            <div className="chip-row">
              <span className="chip">{t('Undo a turn')}</span>
              <span className="chip">{t('Undo one change')}</span>
              <span className="chip">{t('Move a chat')}</span>
            </div>
          </article>

          {/* Card 4: Ask it to check its work */}
          <article id="verification" className="bento-card bento-card--wide">
            <div className="bento-card__top">
              <span className="bento-card__kicker">{t('04 · Checks')}</span>
              <h3 className="bento-card__title">{t('Ask it to check its work')}</h3>
              <p className="bento-card__desc">
                {t('Type')}{' '}<code>/verify</code>{' '}{t('in a chat and the agent works through four steps. A run only counts as checked when a real check or a person confirmed it.')}
              </p>
            </div>

            <div className="verify-tiers">
              <div className="verify-pills" role="tablist" aria-label={t('Steps of /verify')}>
                {VERIFICATION_TIERS.map((tier, idx) => (
                  <button
                    key={tier.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTierIndex === idx}
                    className={`verify-pill ${activeTierIndex === idx ? 'verify-pill--active' : ''}`}
                    onClick={() => setActiveTierIndex(idx)}
                  >
                    <div>{t(tier.step)}</div>
                    <div>{t(tier.title)}</div>
                  </button>
                ))}
              </div>

              {activeTier && (
                <div className="verify-detail">
                  <code className="verify-detail__cmd">{t(activeTier.command)}</code>
                  <span className="verify-detail__note">{t(activeTier.detail)}</span>
                </div>
              )}
            </div>
          </article>

          {/* Card 5: Personal & Business Dual-Instance */}
          <article className="bento-card">
            <div className="bento-card__top">
              <span className="bento-card__kicker">{t('05 · Separate servers')}</span>
              <h3 className="bento-card__title">{t('One for home, one for work')}</h3>
              <p className="bento-card__desc">
                {t('Run two servers that share nothing. The desktop app switches between them from the tray menu.')}
              </p>

              <div className="instance-toggle" role="tablist" aria-label={t('Instance profile')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={profileId === 'personal'}
                  className={`instance-toggle__btn ${profileId === 'personal' ? 'instance-toggle__btn--active' : ''}`}
                  onClick={() => setProfileId('personal')}
                >
                  {t('Personal')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={profileId === 'business'}
                  className={`instance-toggle__btn ${profileId === 'business' ? 'instance-toggle__btn--active' : ''}`}
                  onClick={() => setProfileId('business')}
                >
                  {t('Work')}
                </button>
              </div>
            </div>

            <span className="example-tag">{t('Example data')}</span>
            <div className="instance-panel">
              <div className="instance-panel__line">
                <span>{t('Address')}</span>
                <code>{profile.domain}</code>
              </div>
              <div className="instance-panel__line">
                <span>{t('Models')}</span>
                <code>{t(profile.providerPolicy)}</code>
              </div>
              <div className="instance-panel__line">
                <span>{t('Spent')}</span>
                <code>{t(profile.accounting)}</code>
              </div>
            </div>
          </article>

          {/* Card 6: Connect the services you use */}
          <article className="bento-card bento-card--wide">
            <div className="bento-card__top">
              <span className="bento-card__kicker">{t('06 · Other tools')}</span>
              <h3 className="bento-card__title">{t('Connect the services you use')}</h3>
              <p className="bento-card__desc">
                {t('Cake talks to other tools over MCP, an open standard. Each person connects their own, and tools that bring a small app of their own show it right in the chat.')}
              </p>
            </div>
            <div className="chip-row">
              <span className="chip">{t('GitHub')}</span>
              <span className="chip">{t('Context7')}</span>
              <span className="chip">{t('Your own MCP server')}</span>
              <span className="chip">{t('Ghosthands for Android')}</span>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
