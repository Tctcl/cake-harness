import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import type { Language } from '../lib/language.ts';
import { site } from '../site.config.ts';
import { Provider } from './Provider.tsx';
import '../app/global.css';

const sans = localFont({ src: '../fonts/Figtree-Variable.woff2', variable: '--font-figtree', weight: '300 900' });
const mono = localFont({ src: '../fonts/GeistMono-Variable.woff2', variable: '--font-geist-mono', weight: '100 900', preload: false });

export const rootMetadata: Metadata = {
  metadataBase: new URL(site.url),
  title: { default: site.name, template: `%s | ${site.name}` },
  icons: {
    icon: [
      { url: '/icons/cake-icon.svg', type: 'image/svg+xml' },
      { url: '/icons/cake-icon-32.png', type: 'image/png', sizes: '32x32' },
    ],
    apple: { url: '/icons/apple-touch-icon-180.png', sizes: '180x180' },
  },
  twitter: { card: 'summary_large_image' },
};

export const rootViewport: Viewport = { themeColor: '#161412', viewportFit: 'cover' };

/** The outer page. Each language has its own root layout, so <html lang> is right. */
export function Root({ language, children }: { readonly language: Language; readonly children: ReactNode }) {
  return (
    <html
      lang={language}
      className={`dark ${sans.variable} ${mono.variable}`}
      data-theme="dark"
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <body>
        <Provider language={language}>{children}</Provider>
      </body>
    </html>
  );
}
