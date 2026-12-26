import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { Provider } from '@/components/Provider.tsx';
import { site } from '@/site.config.ts';
import './global.css';

const sans = localFont({ src: '../fonts/Figtree-Variable.woff2', variable: '--font-figtree', weight: '300 900' });
const mono = localFont({ src: '../fonts/GeistMono-Variable.woff2', variable: '--font-geist-mono', weight: '100 900', preload: false });

export const metadata: Metadata = {
  metadataBase: new URL(site.url),
  title: { default: site.title, template: `%s | ${site.name}` },
  description: site.description,
  icons: {
    icon: [
      { url: '/icons/cake-icon.svg', type: 'image/svg+xml' },
      { url: '/icons/cake-icon-32.png', type: 'image/png', sizes: '32x32' },
    ],
    apple: { url: '/icons/apple-touch-icon-180.png', sizes: '180x180' },
  },
  openGraph: { type: 'website', siteName: site.name, locale: 'en_US', images: { url: '/og.png', width: 1200, height: 630, alt: site.title } },
  twitter: { card: 'summary_large_image' },
};

export const viewport: Viewport = { themeColor: '#161412', viewportFit: 'cover' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`dark ${sans.variable} ${mono.variable}`} data-theme="dark" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body>
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
