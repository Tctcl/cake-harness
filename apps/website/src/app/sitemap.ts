import type { MetadataRoute } from 'next';
import { localPath } from '@/lib/language.ts';
import { docs } from '@/lib/source.ts';
import { site } from '@/site.config.ts';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  const paths = ['/', ...docs.en.getPages().map((page) => `${page.url.replace(/\/$/, '')}/`), '/imprint/', '/privacy/'];
  return paths.flatMap((path) => {
    const languages = { en: `${site.url}${path}`, de: `${site.url}${localPath('de', path)}` };
    return [languages.en, languages.de].map((url) => ({ url, alternates: { languages } }));
  });
}
