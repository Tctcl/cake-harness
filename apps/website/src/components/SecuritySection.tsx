import { SACRED_ZONES, type SacredZone } from '../data/showcaseData.ts';
import { DatabaseIcon, KeyIcon, NetworkIcon, ShieldIcon } from './Icons.tsx';

function renderSacredIcon(id: SacredZone['id']) {
  switch (id) {
    case 'data':
      return <DatabaseIcon size={18} />;
    case 'secrets':
      return <KeyIcon size={18} />;
    case 'permissions':
      return <ShieldIcon size={18} />;
    case 'workers':
      return <NetworkIcon size={18} />;
  }
}

export function SecuritySection() {
  return (
    <section id="security" className="band">
      <div className="site-container">
        <div className="section-header">
          <span className="section-kicker">Security architecture · The 4 Sacred Zones</span>
          <h2 className="section-title">Strict boundaries where mistakes cannot happen.</h2>
          <p className="section-lead">
            Cake moves fast on surfaces and prompts while holding four non-negotiable zones behind
            cryptographic pinning, exact-call hashing, and tenant isolation.
          </p>
        </div>

        <div className="sacred-grid">
          {SACRED_ZONES.map((zone) => (
            <article key={zone.id} className="sacred-card">
              <div className="sacred-card__head">
                <span className="sacred-icon">{renderSacredIcon(zone.id)}</span>
                <h3 className="sacred-card__title">{zone.title}</h3>
              </div>
              <p className="sacred-card__summary">{zone.summary}</p>
              <ul className="sacred-list">
                {zone.bullets.map((bullet) => (
                  <li key={bullet}>{bullet}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
