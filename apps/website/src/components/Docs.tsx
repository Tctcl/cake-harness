import defaultMdxComponents from 'fumadocs-ui/mdx';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { localPath, translate, type Language } from '../lib/language.ts';
import { pageMetadata } from '../lib/metadata.ts';
import { docs } from '../lib/source.ts';
import { site } from '../site.config.ts';
import { CakeMark, CakeWord } from './Icons.tsx';
import { LanguageLink } from './Language.tsx';
import { LegalLinks } from './LegalLinks.tsx';

export function DocsShell({ language, children }: { readonly language: Language; readonly children: ReactNode }) {
  const t = translate(language);
  return (
    <DocsLayout
      tree={docs[language].getPageTree()}
      nav={{
        url: localPath(language, '/'),
        title: (
          <span className="site-brand">
            <CakeMark className="site-brand__mark" size={26} />
            <CakeWord className="site-brand__word" />
          </span>
        ),
      }}
      links={[
        { text: t('Go to the start page'), url: localPath(language, '/') },
        { text: t('Developers'), url: site.developers[language], external: true },
        { text: t('Ask on Discord'), url: site.discord, external: true },
        { type: 'custom', children: <LanguageLink className="docs-language" /> },
      ]}
      githubUrl={site.repo}
      themeSwitch={{ mode: 'light-dark' }}
    >
      {children}
    </DocsLayout>
  );
}

export async function DocsContent({ language, slug }: { readonly language: Language; readonly slug: string[] | undefined }) {
  const page = docs[language].getPage(slug);
  if (!page) notFound();
  const { body: Body, toc } = await page.data.load();
  return (
    <DocsPage toc={toc}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <Body components={{ ...defaultMdxComponents }} />
        <p className="docs-edit">
          <a href={`${site.repo}/edit/main/apps/website/content/${language}/${page.path}`}>
            {translate(language)('Suggest a change to this page')}
          </a>
        </p>
      </DocsBody>
      <LegalLinks />
    </DocsPage>
  );
}

export function docsMetadata(language: Language, slug: string[] | undefined): Metadata {
  const page = docs[language].getPage(slug);
  if (!page) notFound();
  return pageMetadata(language, slug?.length ? `/docs/${slug.join('/')}/` : '/docs/', page.data.title, page.data.description);
}
