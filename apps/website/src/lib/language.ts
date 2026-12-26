import type { Metadata } from 'next';
import { de } from '../data/de.ts';

export type Language = 'en' | 'de';

/** German pages live under /de/ with the same address as the English ones. */
export const localPath = (language: Language, path: string): string => (language === 'de' ? `/de${path}` : path);

/** Tells search engines which page is the same one in the other language. */
export const alternates = (language: Language, path: string): NonNullable<Metadata['alternates']> => ({
  canonical: localPath(language, path),
  languages: { en: path, de: localPath('de', path), 'x-default': path },
});

/** Returns the text in the page's language. Fails if a German text is missing. */
export const translate = (language: Language) => (text: string): string => {
  if (language === 'en') return text;
  const german = de[text];
  if (german === undefined) throw new Error(`No German text for: ${text}`);
  return german;
};
