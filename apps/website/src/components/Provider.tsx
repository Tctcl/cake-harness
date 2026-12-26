'use client';
import { RootProvider } from 'fumadocs-ui/provider/next';
import type { ReactNode } from 'react';
import { Search } from './Search.tsx';

export function Provider({ children }: { readonly children: ReactNode }) {
  return (
    <RootProvider
      theme={{ attribute: ['class', 'data-theme'], defaultTheme: 'dark', enableSystem: false, storageKey: 'cake-website-theme' }}
      search={{ SearchDialog: Search }}
    >
      {children}
    </RootProvider>
  );
}
