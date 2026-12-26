'use client';
import Link from 'next/link';
import { localPath } from '../lib/language.ts';
import { CakeMark } from './Icons.tsx';
import { useLanguage, useT } from './Language.tsx';
import { LegalLinks } from './LegalLinks.tsx';

export function NotFound() {
  const t = useT();
  const language = useLanguage();
  return (
    <>
      <main className="not-found">
        <CakeMark size={72} />
        <h1 className="section-title">{t('Nothing here')}</h1>
        <p className="section-lead">{t('This page moved or never existed.')}</p>
        <div className="hero-ctas">
          <Link className="btn btn--primary" href={localPath(language, '/')}>
            {t('Go to the start page')}
          </Link>
          <Link className="btn btn--outline" href={localPath(language, '/docs/')}>
            {t('Open the docs')}
          </Link>
        </div>
      </main>
      <LegalLinks />
    </>
  );
}
