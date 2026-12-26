import { loader } from 'fumadocs-core/source';
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema';
import { defineDocs } from 'fumadocs-mdx/macro';

const en = defineDocs({
  dir: 'content/en',
  docs: { schema: pageSchema },
  meta: { schema: metaSchema },
});

const de = defineDocs({
  dir: 'content/de',
  docs: { schema: pageSchema },
  meta: { schema: metaSchema },
});

export const docs = {
  en: loader(en.toFumadocsSource(), { baseUrl: '/docs' }),
  de: loader(de.toFumadocsSource(), { baseUrl: '/de/docs' }),
};

// Every address exists in both languages, because the pages point at each other with hreflang.
const slugs = (language: keyof typeof docs) => docs[language].getPages().map((page) => page.slugs.join('/')).sort().join(' ');
if (slugs('en') !== slugs('de')) throw new Error(`The docs differ.\nEnglish: ${slugs('en')}\nGerman: ${slugs('de')}`);
