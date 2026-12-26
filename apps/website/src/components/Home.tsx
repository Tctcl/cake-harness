import { ArchitectureSection } from './ArchitectureSection.tsx';
import { DownloadSection } from './DownloadSection.tsx';
import { Footer } from './Footer.tsx';
import { Header } from './Header.tsx';
import { QuickstartSection } from './QuickstartSection.tsx';
import { SecuritySection } from './SecuritySection.tsx';
import { SurfaceShowcase } from './SurfaceShowcase.tsx';

export function Home() {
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
