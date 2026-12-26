import type { Metadata } from 'next';
import { DocsContent, docsMetadata } from '@/components/Docs.tsx';
import { docs } from '@/lib/source.ts';

interface Props {
  params: Promise<{ slug?: string[] }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return docs.en.generateParams();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return docsMetadata('en', (await params).slug);
}

export default async function Page({ params }: Props) {
  return <DocsContent language="en" slug={(await params).slug} />;
}
