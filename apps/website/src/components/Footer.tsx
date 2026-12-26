'use client';
import Link from 'next/link';
import { site } from '../site.config.ts';
import { CakeMark, CakeWord } from './Icons.tsx';
import { useLanguage, useT } from './Language.tsx';
import { localPath } from '../lib/language.ts';

export function Footer() {
  const t = useT();
  const language = useLanguage();
  return (
    <footer className="site-footer">
      <div className="site-container site-footer__inner">
        <div className="site-footer__left">
          <a href={localPath(language, '/#top')} className="site-brand" aria-label={t('Back to the top')}>
            <CakeMark className="site-brand__mark" size={26} />
            <CakeWord className="site-brand__word" />
          </a>
          <p className="site-footer__copy">{t('MIT License · Copyright 2026 Luke Hohlin (tctcl)')}</p>
        </div>

        <nav className="site-footer__links" aria-label={t('Footer')}>
          <Link href={localPath(language, '/docs/')}>{t('Docs')}</Link>
          <a href={site.developers[language]}>{t('Developers')}</a>
          <a href={site.repo}>{t('GitHub')}</a>
          <a href={site.discord}>{t('Ask on Discord')}</a>
          <a href={site.security}>{t('Report a security problem')}</a>
          <Link href={localPath(language, '/imprint/')}>{t('Imprint')}</Link>
          <Link href={localPath(language, '/privacy/')}>{t('Privacy')}</Link>
        </nav>
      </div>
    </footer>
  );
}
