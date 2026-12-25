import { useState } from 'react';
import {
  CODING_CLIS,
  INSTANCE_PROFILES,
  TOPOLOGY_NODES,
  VERIFICATION_TIERS,
  type InstanceProfileId,
  type TopologyNodeId,
} from '../data/showcaseData.ts';

export function ArchitectureSection() {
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
          <span className="section-kicker">Architecture · Zero inbound ports</span>
          <h2 className="section-title">One 2-container Hub. Outbound workers everywhere.</h2>
          <p className="section-lead">
            The VPS Hub stays online 24/7 with Fastify and Postgres. Your PC, remote servers, and
            Android phone connect outbound over WSS—no open firewall ports or Docker socket
            required. Click any node to inspect its link.
          </p>
        </div>

        <div className="topology-card">
          <svg
            className="topology-svg"
            viewBox="0 0 960 270"
            role="img"
            aria-label="Cake zero inbound ports topology diagram"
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
              HTTPS / SSE
            </text>
            <text
              x="654"
              y="66"
              textAnchor="middle"
              fill="var(--cake-amber)"
              fontSize="11"
              fontFamily="var(--cake-font-code)"
            >
              outbound WSS
            </text>
            <text
              x="654"
              y="214"
              textAnchor="middle"
              fill="var(--cake-ink-muted)"
              fontSize="11"
              fontFamily="var(--cake-font-code)"
            >
              HTTP MCP
            </text>

            {/* Node 1: Clients */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label="Inspect Desktop, Phone, and TUI clients"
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
                Desktop · Phone · TUI
              </text>
              <text
                x="36"
                y="118"
                fill="var(--cake-ink-muted)"
                fontSize="12.5"
                fontFamily="var(--cake-font-ui)"
              >
                Electron, 390px PWA, psmux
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
                Live diffs &amp; approvals
              </text>
              <text
                x="48"
                y="176"
                fill="var(--cake-amber)"
                fontSize="11.5"
                fontFamily="var(--cake-font-code)"
              >
                Global Pause All synced
              </text>
            </g>

            {/* Node 2: 2-Container VPS Hub */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label="Inspect 2-Container VPS Hub"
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
                2-Container VPS Hub
              </text>
              <text
                x="374"
                y="97"
                fill="var(--cake-ink-muted)"
                fontSize="12.5"
                fontFamily="var(--cake-font-code)"
              >
                Fastify + chord-postgres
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
                • Invite-only userId vault
              </text>
              <text
                x="388"
                y="160"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                • Market ROI &amp; runs.jsonl
              </text>
              <text
                x="388"
                y="182"
                fill="var(--cake-added)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                • 0 open worker ports
              </text>
            </g>

            {/* Node 3: Outbound Workers */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label="Inspect Outbound cake-worker nodes"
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
                cake-worker (Outbound WSS)
              </text>
              <text
                x="720"
                y="68"
                fill="var(--cake-ink-muted)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                Home PC · VPS · Termux
              </text>
              <text
                x="720"
                y="92"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                pi-env Job Objects · 7 CLIs
              </text>
              <text
                x="720"
                y="112"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                NOCA Browser &amp; Desktop GUI
              </text>
            </g>

            {/* Node 4: Remote HTTP MCP */}
            <g
              className="topology-node"
              tabIndex={0}
              role="button"
              aria-label="Inspect Remote HTTP MCP and SEP-1865 apps"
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
                Remote HTTP MCP
              </text>
              <text
                x="720"
                y="200"
                fill="var(--cake-ink-muted)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                cake-dash · Context7 · GitHub
              </text>
              <text
                x="720"
                y="224"
                fill="var(--cake-ink-2)"
                fontSize="12"
                fontFamily="var(--cake-font-code)"
              >
                Ghosthands + SEP-1865 apps
              </text>
            </g>
          </svg>

          <div className="topology-detail">
            <div>
              <div className="topology-detail__title">{nodeInfo.title}</div>
              <div>{nodeInfo.summary}</div>
            </div>
            <span className="topology-detail__meta">{nodeInfo.transport}</span>
          </div>
        </div>

        <div className="bento-grid">
          {/* Card 1: 7 Coding CLIs + Any Open/Local Model */}
          <article className="bento-card bento-card--wide">
            <div className="bento-card__top">
              <span className="bento-card__kicker">01 · Universal ACP &amp; Model Bridge</span>
              <h3 className="bento-card__title">7 Coding CLIs + Any Open or Local Model</h3>
              <p className="bento-card__desc">
                Drive native coding agents over ACP from your desktop or phone, alongside Cake&apos;s
                built-in Pi runtime and local or open-weight endpoints.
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
              <span className="bento-card__kicker">02 · Live Market &amp; ROI</span>
              <h3 className="bento-card__title">Live Market &amp; Subscription ROI</h3>
              <p className="bento-card__desc">
                Auto-syncs <code>models.dev</code>, OpenRouter, Aider Polyglot, SWE-bench, and UGI
                plus exact per-project spend and subsidy multipliers.
              </p>
            </div>
            <div className="stat-row">
              <div className="stat-box">
                <span className="stat-box__val">10,977+</span>
                <span className="stat-box__label">Models indexed</span>
              </div>
              <div className="stat-box">
                <span className="stat-box__val">10x pool</span>
                <span className="stat-box__label">OpenCode Go ROI</span>
              </div>
            </div>
          </article>

          {/* Card 3: Shadow Git Snapshots & git bundle Move Chat */}
          <article className="bento-card">
            <div className="bento-card__top">
              <span className="bento-card__kicker">03 · Reversible Workspaces</span>
              <h3 className="bento-card__title">Shadow Git Snapshots &amp; Move Chat</h3>
              <p className="bento-card__desc">
                Every Build turn snapshots out-of-tree without touching <code>.git</code>. Undo-first
                restore, hunk-level revert, and zero-pollution cross-machine{' '}
                <code>git bundle</code> Move Chat.
              </p>
            </div>
            <div className="chip-row">
              <span className="chip">Out-of-tree .git</span>
              <span className="chip">Hunk revert</span>
              <span className="chip">git bundle transfer</span>
            </div>
          </article>

          {/* Card 4: 4-Tier Autonomous Verification (/verify) */}
          <article id="verification" className="bento-card bento-card--wide">
            <div className="bento-card__top">
              <span className="bento-card__kicker">04 · Evidence-Gated Completion</span>
              <h3 className="bento-card__title">4-Tier Autonomous Verification (/verify)</h3>
              <p className="bento-card__desc">
                Runs only finish with recorded check and observation IDs. Step through the 4
                verification tiers from static hygiene to adversarial multi-persona review.
              </p>
            </div>

            <div className="verify-tiers">
              <div className="verify-pills" role="tablist" aria-label="Verification tiers">
                {VERIFICATION_TIERS.map((tier, idx) => (
                  <button
                    key={tier.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTierIndex === idx}
                    className={`verify-pill ${activeTierIndex === idx ? 'verify-pill--active' : ''}`}
                    onClick={() => setActiveTierIndex(idx)}
                  >
                    <div>{tier.step}</div>
                    <div>{tier.title}</div>
                  </button>
                ))}
              </div>

              {activeTier && (
                <div className="verify-detail">
                  <code className="verify-detail__cmd">$ {activeTier.command}</code>
                  <span className="verify-detail__note">{activeTier.detail}</span>
                </div>
              )}
            </div>
          </article>

          {/* Card 5: Personal & Business Dual-Instance */}
          <article className="bento-card">
            <div className="bento-card__top">
              <span className="bento-card__kicker">05 · Dual-Instance Isolation</span>
              <h3 className="bento-card__title">Personal &amp; Business Dual-Instance</h3>
              <p className="bento-card__desc">
                Separate personal tinkering from GmbH client workloads with hard DSGVO/ZDR provider
                guardrails.
              </p>

              <div className="instance-toggle" role="tablist" aria-label="Instance profile">
                <button
                  type="button"
                  role="tab"
                  aria-selected={profileId === 'personal'}
                  className={`instance-toggle__btn ${profileId === 'personal' ? 'instance-toggle__btn--active' : ''}`}
                  onClick={() => setProfileId('personal')}
                >
                  Personal
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={profileId === 'business'}
                  className={`instance-toggle__btn ${profileId === 'business' ? 'instance-toggle__btn--active' : ''}`}
                  onClick={() => setProfileId('business')}
                >
                  Business / GmbH
                </button>
              </div>
            </div>

            <div className="instance-panel">
              <div className="instance-panel__line">
                <span>Hub</span>
                <code>{profile.domain}</code>
              </div>
              <div className="instance-panel__line">
                <span>Routing</span>
                <code>{profile.providerPolicy}</code>
              </div>
              <div className="instance-panel__line">
                <span>Ledger</span>
                <code>{profile.accounting}</code>
              </div>
            </div>
          </article>

          {/* Card 6: Companion cake-dash Control Plane */}
          <article className="bento-card bento-card--wide">
            <div className="bento-card__top">
              <span className="bento-card__kicker">06 · Composable Control Plane</span>
              <h3 className="bento-card__title">Companion cake-dash Control Plane</h3>
              <p className="bento-card__desc">
                Connect your self-evolving personal dashboard over per-user scoped MCP and render
                live interactive apps inline via <code>SEP-1865</code> inside Cake&apos;s sealed
                sandboxed Artifact frame—while Cake stays focused strictly on the MIT AI harness.
              </p>
            </div>
            <div className="chip-row">
              <span className="chip">Scoped HTTP MCP</span>
              <span className="chip">SEP-1865 inline apps</span>
              <span className="chip">cake-agent --acp</span>
              <span className="chip">Ghosthands Android bridge</span>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
