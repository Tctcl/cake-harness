'use client';
import { usePathname } from 'next/navigation';
import { createContext, useContext, type ReactNode } from 'react';
import { translate, type Language } from '../lib/language.ts';

const LanguageContext = createContext<Language>('en');

export function LanguageProvider({ language, children }: { readonly language: Language; readonly children: ReactNode }) {
  return <LanguageContext value={language}>{children}</LanguageContext>;
}

export const useLanguage = (): Language => useContext(LanguageContext);
export const useT = () => translate(useLanguage());

/** Goes to the same page in the other language. A plain link, because each language is its own document. */
export function LanguageLink({ className }: { readonly className?: string }) {
  const german = useLanguage() === 'de';
  const path = usePathname();
  // A page that doesn't exist has no other language to go to.
  const target = path.includes('404') || path.includes('not-found') ? '/' : path;
  const href = german ? target.replace(/^\/de(?=\/|$)/, '') || '/' : `/de${target}`;
  return (
    <a className={className} href={href} hrefLang={german ? 'en' : 'de'} lang={german ? 'en' : 'de'}>
      {german ? 'English' : 'Deutsch'}
    </a>
  );
}
