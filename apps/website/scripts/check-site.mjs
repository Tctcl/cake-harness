// Checks the built site in dist/: internal links, page basics, and that nothing loads from another server.
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const dist = path.resolve('dist');
const names = (await readdir(dist, { recursive: true })).map((name) => name.replaceAll('\\', '/'));
const cache = new Map();
const read = async (file) => {
  if (!cache.has(file)) cache.set(file, await readFile(file, 'utf8'));
  return cache.get(file);
};

const problems = new Set();
for (const file of ['index.html', '404.html', 'robots.txt', 'sitemap.xml', 'og.png', 'api/search']) {
  if (!existsSync(path.join(dist, file))) problems.add(`missing ${file}`);
}

const pages = names.filter((name) => name.endsWith('.html'));
for (const page of pages) {
  const url = `/${page.replace(/index\.html$/, '')}`;
  const html = await read(path.join(dist, page));

  if (!page.includes('404') && !page.startsWith('_not-found')) {
    for (const tag of ['rel="canonical"', 'property="og:title"', 'property="og:description"', 'property="og:image"', '<h1']) {
      if (!html.includes(tag)) problems.add(`${url} has no ${tag}`);
    }
  }
  for (const [tag] of html.matchAll(/<(?:script|img|iframe|source|video|audio)\b[^>]*\ssrc="(?:https?:)?\/\/[^>]*>/g)) problems.add(`${url} loads ${tag.slice(0, 120)}`);
  for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
    if (/rel="(?:stylesheet|preload|preconnect|dns-prefetch|icon)"/.test(tag) && /href="(?:https?:)?\/\//.test(tag)) problems.add(`${url} loads ${tag.slice(0, 120)}`);
  }

  for (const [, link] of html.matchAll(/<(?:a|img)\b[^>]*?\s(?:href|src)="([^"]+)"/g)) {
    const target = new URL(link.replaceAll('&amp;', '&'), `http://site${url}`);
    if (target.host !== 'site') continue;
    const file = path.join(dist, decodeURIComponent(target.pathname));
    const found = target.pathname.endsWith('/') ? path.join(file, 'index.html') : file;
    if (!existsSync(found)) problems.add(`${url} -> ${link}`);
    else if (target.hash && found.endsWith('.html') && !(await read(found)).includes(`id="${decodeURIComponent(target.hash.slice(1))}"`)) problems.add(`${url} -> ${link} (no such heading)`);
  }
}

for (const name of names.filter((item) => item.endsWith('.css'))) {
  for (const [match] of (await read(path.join(dist, name))).matchAll(/(?:url\(|@import\s+)["']?(?:https?:)?\/\/[^)"']*/g)) problems.add(`${name} loads ${match}`);
}

console.log(problems.size ? [...problems].join('\n') : `@cake/website: ${pages.length} pages, links and files are fine`);
process.exitCode = problems.size ? 1 : 0;
