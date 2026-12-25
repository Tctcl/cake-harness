import { useEffect, useState } from 'react';
import { ArchitectureSection } from './components/ArchitectureSection.tsx';
import { Footer } from './components/Footer.tsx';
import { Header } from './components/Header.tsx';
import { QuickstartSection } from './components/QuickstartSection.tsx';
import { SecuritySection } from './components/SecuritySection.tsx';
import { SurfaceShowcase } from './components/SurfaceShowcase.tsx';
import type { ThemeMode } from './data/showcaseData.ts';

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('cake-website-theme');
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return 'dark';
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem('cake-website-theme', theme);
    } catch {
      // Ignore storage access restrictions
    }
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  return (
    <div id="top">
      <Header theme={theme} onToggleTheme={handleToggleTheme} />
      <main>
        <SurfaceShowcase />
        <ArchitectureSection />
        <SecuritySection />
        <QuickstartSection />
      </main>
      <Footer />
    </div>
  );
}
