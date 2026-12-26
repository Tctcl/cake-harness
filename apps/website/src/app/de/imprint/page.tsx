import { LegalPage } from '@/components/LegalPage.tsx';
import { imprint } from '@/lib/legal.ts';
import { pageMetadata } from '@/lib/metadata.ts';

const content = imprint('de');

export const metadata = pageMetadata('de', '/imprint/', content.title, content.description);

export default function Page() {
  return <LegalPage content={content} />;
}
