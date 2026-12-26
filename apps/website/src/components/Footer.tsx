import Link from 'next/link';
import { site } from '../site.config.ts';
import { CakeMark, CakeWord } from './Icons.tsx';

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="site-container site-footer__inner">
        <div className="site-footer__left">
          <a href="#top" className="site-brand" aria-label="Back to the top">
            <CakeMark className="site-brand__mark" size={26} />
            <CakeWord className="site-brand__word" />
          </a>
          <p className="site-footer__copy">MIT License · Copyright 2026 Luke Hohlin (tctcl)</p>
        </div>

        <nav className="site-footer__links" aria-label="Footer">
          <Link href="/docs/">Docs</Link>
          <a href={site.developers}>Developers</a>
          <a href={site.repo}>GitHub</a>
          <a href={site.discord}>Ask on Discord</a>
          <a href={site.security}>Report a security problem</a>
          <a href={site.imprint}>Imprint</a>
          <a href={site.privacy}>Privacy</a>
        </nav>
      </div>
    </footer>
  );
}
