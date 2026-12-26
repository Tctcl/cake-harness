'use client';
import { RootProvider } from 'fumadocs-ui/provider/next';
import type { ReactNode } from 'react';
import { fumadocsGerman } from '../data/fumadocs.de.ts';
import type { Language } from '../lib/language.ts';
import { LanguageProvider } from './Language.tsx';
import { Search } from './Search.tsx';

export function Provider({ language, children }: { readonly language: Language; readonly children: ReactNode }) {
  return (
    <LanguageProvider language={language}>
      <RootProvider
        theme={{ attribute: ['class', 'data-theme'], defaultTheme: 'dark', enableSystem: false, storageKey: 'cake-website-theme' }}
        search={{ SearchDialog: Search }}
        {...(language === 'de' ? { i18n: { locale: 'de', translations: fumadocsGerman } } : {})}
      >
        {children}
      </RootProvider>
    </LanguageProvider>
  );
}
