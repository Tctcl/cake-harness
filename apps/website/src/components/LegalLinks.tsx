'use client';
import Link from 'next/link';
import { localPath } from '../lib/language.ts';
import { useLanguage, useT } from './Language.tsx';

/** Imprint and privacy, for pages without the big footer. */
export function LegalLinks() {
  const t = useT();
  const language = useLanguage();
  return (
    <footer className="legal-links">
      <Link href={localPath(language, '/imprint/')}>{t('Imprint')}</Link>
      <Link href={localPath(language, '/privacy/')}>{t('Privacy')}</Link>
    </footer>
  );
}
