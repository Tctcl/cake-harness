import type { MetadataRoute } from 'next';
import { docs } from '@/lib/source.ts';
import { site } from '@/site.config.ts';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  const pages = ['/', ...docs.getPages().map((page) => `${page.url.replace(/\/$/, '')}/`)];
  return pages.map((path) => ({ url: `${site.url}${path}` }));
}
