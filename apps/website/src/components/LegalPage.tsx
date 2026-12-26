import type { LegalText } from '../lib/legal.ts';
import { Footer } from './Footer.tsx';
import { Header } from './Header.tsx';

export function LegalPage({ content }: { readonly content: LegalText }) {
  return (
    <div id="top">
      <Header />
      <main className="site-container legal-page">
        <h1 className="section-title">{content.title}</h1>
        {content.note && <p className="alpha-note">{content.note}</p>}
        {content.blocks.map((block) => (
          <section key={block.heading ?? 'intro'}>
            {block.heading && <h2>{block.heading}</h2>}
            {block.text.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </section>
        ))}
        <p>{content.date}</p>
      </main>
      <Footer />
    </div>
  );
}
