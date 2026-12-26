import type { Metadata } from 'next';
import { NotFound } from '@/components/NotFound.tsx';

/** nginx answers with this page for unknown addresses under /de/. */
export const metadata: Metadata = { title: 'Seite nicht gefunden', robots: { index: false } };

export default NotFound;
