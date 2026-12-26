import { LegalPage } from '@/components/LegalPage.tsx';
import { privacy } from '@/lib/legal.ts';
import { pageMetadata } from '@/lib/metadata.ts';

const content = privacy('de');

export const metadata = pageMetadata('de', '/privacy/', content.title, content.description);

export default function Page() {
  return <LegalPage content={content} />;
}
