import type { Metadata } from 'next';
import Link from 'next/link';
import { CakeMark } from '@/components/Icons.tsx';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false } };

export default function NotFound() {
  return (
    <main className="not-found">
      <CakeMark size={72} />
      <h1 className="section-title">Nothing here</h1>
      <p className="section-lead">This page moved or never existed.</p>
      <div className="hero-ctas">
        <Link className="btn btn--primary" href="/">
          Go to the start page
        </Link>
        <Link className="btn btn--outline" href="/docs/">
          Open the docs
        </Link>
      </div>
    </main>
  );
}
