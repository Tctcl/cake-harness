import type { Metadata } from 'next';
import { ArchitectureSection } from '@/components/ArchitectureSection.tsx';
import { DownloadSection } from '@/components/DownloadSection.tsx';
import { Footer } from '@/components/Footer.tsx';
import { Header } from '@/components/Header.tsx';
import { QuickstartSection } from '@/components/QuickstartSection.tsx';
import { SecuritySection } from '@/components/SecuritySection.tsx';
import { SurfaceShowcase } from '@/components/SurfaceShowcase.tsx';
import { site } from '@/site.config.ts';

export const metadata: Metadata = {
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    siteName: site.name,
    title: site.title,
    description: site.description,
    url: '/',
    images: { url: '/og.png', width: 1200, height: 630, alt: site.title },
  },
};

export default function Page() {
  return (
    <div id="top">
      <Header />
      <main>
        <SurfaceShowcase />
        <ArchitectureSection />
        <SecuritySection />
        <DownloadSection />
        <QuickstartSection />
      </main>
      <Footer />
    </div>
  );
}
