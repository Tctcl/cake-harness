import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import type { ReactNode } from 'react';
import { CakeMark, CakeWord } from '@/components/Icons.tsx';
import { docs } from '@/lib/source.ts';
import { site } from '@/site.config.ts';

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <DocsLayout
      tree={docs.getPageTree()}
      nav={{
        title: (
          <span className="site-brand">
            <CakeMark className="site-brand__mark" size={26} />
            <CakeWord className="site-brand__word" />
          </span>
        ),
      }}
      links={[
        { text: 'Website', url: '/' },
        { text: 'Developers', url: site.developers, external: true },
        { text: 'Ask on Discord', url: site.discord, external: true },
      ]}
      githubUrl={site.repo}
      themeSwitch={{ mode: 'light-dark' }}
    >
      {children}
    </DocsLayout>
  );
}
