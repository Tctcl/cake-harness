import { LegalPage } from '@/components/LegalPage.tsx';
import { imprint } from '@/lib/legal.ts';
import { pageMetadata } from '@/lib/metadata.ts';

const content = imprint('en');

export const metadata = pageMetadata('en', '/imprint/', content.title, content.description);

export default function Page() {
  return <LegalPage content={content} />;
}
