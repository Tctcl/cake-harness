import type { Metadata } from 'next';
import { NotFound } from '@/components/NotFound.tsx';
import { Root } from '@/components/Root.tsx';

export const metadata: Metadata = { title: 'Page not found | Cake', robots: { index: false } };

export default function GlobalNotFound() {
  return (
    <Root language="en">
      <NotFound />
    </Root>
  );
}
