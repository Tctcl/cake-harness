'use client';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { site } from '../site.config.ts';
import { CakeMark, CakeWord, GitHubIcon, MoonIcon, SunIcon } from './Icons.tsx';

const SECTIONS = [
  { href: '#surfaces', label: 'Tour' },
  { href: '#architecture', label: 'How it works' },
  { href: '#security', label: 'Safety' },
  { href: '#download', label: 'Download' },
] as const;

export function Header() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // The page is built with the dark theme, so the first render has to match it.
  const dark = !mounted || resolvedTheme !== 'light';

  return (
    <header className="site-header">
      <div className="site-container site-header__inner">
        <a href="#top" className="site-brand" aria-label="Cake home">
          <CakeMark className="site-brand__mark" size={30} />
          <CakeWord className="site-brand__word" />
        </a>

        <nav className="site-nav" aria-label="Primary">
          {SECTIONS.map((item) => (
            <a key={item.href} href={item.href} className="site-nav__link site-nav__link--section">
              {item.label}
            </a>
          ))}
          <Link href="/docs/" className="site-nav__link">
            Docs
          </Link>
          <a href={site.developers} className="site-nav__link">
            Developers
          </a>
        </nav>

        <div className="site-header__actions">
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme(dark ? 'light' : 'dark')}
            aria-label={dark ? 'Use the light theme' : 'Use the dark theme'}
          >
            {dark ? <SunIcon size={15} /> : <MoonIcon size={15} />}
            <span>{dark ? 'Light' : 'Dark'}</span>
          </button>

          <a href={site.repo} className="btn btn--sm btn--primary site-header__github">
            <GitHubIcon size={15} />
            <span>GitHub</span>
          </a>
        </div>
      </div>
    </header>
  );
}
