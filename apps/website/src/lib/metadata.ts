import type { Metadata } from 'next';
import { site } from '../site.config.ts';
import { alternates, localPath, type Language } from './language.ts';

/** Title, description, canonical address, hreflang and link preview for one page. `path` is the English address. */
export function pageMetadata(language: Language, path: string, title?: string, description?: string): Metadata {
  const text = description ?? site.description[language];
  return {
    title: title ?? { absolute: site.title[language] },
    description: text,
    alternates: alternates(language, path),
    openGraph: {
      type: 'website',
      siteName: site.name,
      locale: language === 'de' ? 'de_DE' : 'en_US',
      title: title ?? site.title[language],
      description: text,
      url: localPath(language, path),
      images: { url: language === 'de' ? '/og-de.png' : '/og.png', width: 1200, height: 630, alt: site.title[language] },
    },
  };
}
