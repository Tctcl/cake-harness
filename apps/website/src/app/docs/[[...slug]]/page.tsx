import defaultMdxComponents from 'fumadocs-ui/mdx';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { docs } from '@/lib/source.ts';
import { site } from '@/site.config.ts';

interface Props {
  params: Promise<{ slug?: string[] }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return docs.generateParams();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = docs.getPage((await params).slug);
  if (!page) notFound();
  const { title } = page.data;
  const description = page.data.description ?? site.description;
  const url = `${page.url.replace(/\/$/, '')}/`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: 'article', siteName: site.name, title, description, url, images: '/og.png' },
  };
}

export default async function Page({ params }: Props) {
  const page = docs.getPage((await params).slug);
  if (!page) notFound();
  const { body: Body, toc } = await page.data.load();
  return (
    <DocsPage toc={toc}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <Body components={{ ...defaultMdxComponents }} />
        <p className="docs-edit">
          <a href={`${site.repo}/edit/main/apps/website/content/docs/${page.path}`}>Suggest a change to this page</a>
        </p>
      </DocsBody>
    </DocsPage>
  );
}
