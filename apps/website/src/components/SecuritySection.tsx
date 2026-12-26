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
          <span className="section-kicker">Safety</span>
          <h2 className="section-title">You stay in charge.</h2>
          <p className="section-lead">
            Agents make mistakes. These four things have fixed rules that an agent can&apos;t talk its way
            around.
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
