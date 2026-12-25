import { DISCORD_URL, GITHUB_URL, SECURITY_EMAIL } from '../data/showcaseData.ts';
import { CakeMark, CakeWord } from './Icons.tsx';

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="site-container site-footer__inner">
        <div className="site-footer__left">
          <a href="#top" className="site-brand" aria-label="Cake top">
            <CakeMark className="site-brand__mark" size={26} />
            <CakeWord className="site-brand__word" />
          </a>
          <p className="site-footer__copy">
            MIT License · Copyright 2026 Luke Hohlin (tctcl)
          </p>
        </div>

        <nav className="site-footer__links" aria-label="Footer">
          <a href={GITHUB_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href={DISCORD_URL} target="_blank" rel="noreferrer">
            Ask on Discord
          </a>
          <a href={SECURITY_EMAIL}>Security</a>
          <a href="#architecture">Architecture</a>
          <a href="#deploy">Docs</a>
        </nav>
      </div>
    </footer>
  );
}
