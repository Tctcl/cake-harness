'use client';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { site } from '../site.config.ts';
import { CakeMark, CakeWord, GitHubIcon, MoonIcon, SunIcon } from './Icons.tsx';
import { LanguageLink, useLanguage, useT } from './Language.tsx';
import { localPath } from '../lib/language.ts';

const SECTIONS = [
  { href: '#surfaces', label: 'Tour' },
  { href: '#architecture', label: 'How it works' },
  { href: '#security', label: 'Safety' },
  { href: '#download', label: 'Download' },
] as const;

export function Header() {
  const t = useT();
  const language = useLanguage();
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // The page is built with the dark theme, so the first render has to match it.
  const dark = !mounted || resolvedTheme !== 'light';

  return (
    <header className="site-header">
      <div className="site-container site-header__inner">
        <a href={localPath(language, '/#top')} className="site-brand" aria-label={t('Cake home')}>
          <CakeMark className="site-brand__mark" size={30} />
          <CakeWord className="site-brand__word" />
        </a>

        <nav className="site-nav" aria-label={t('Primary')}>
          {SECTIONS.map((item) => (
            <a key={item.href} href={localPath(language, `/${item.href}`)} className="site-nav__link site-nav__link--section">
              {t(item.label)}
            </a>
          ))}
          <Link href={localPath(language, '/docs/')} className="site-nav__link">
            {t('Docs')}
          </Link>
          <a href={site.developers[language]} className="site-nav__link site-nav__link--developers">
            {t('Developers')}
          </a>
        </nav>

        <div className="site-header__actions">
          <LanguageLink className="site-nav__link" />
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme(dark ? 'light' : 'dark')}
            aria-label={dark ? t('Use the light theme') : t('Use the dark theme')}
          >
            {dark ? <SunIcon size={15} /> : <MoonIcon size={15} />}
            <span>{dark ? t('Light') : t('Dark')}</span>
          </button>

          <a href={site.repo} className="btn btn--sm btn--primary site-header__github">
            <GitHubIcon size={15} />
            <span>{t('GitHub')}</span>
          </a>
        </div>
      </div>
    </header>
  );
}
