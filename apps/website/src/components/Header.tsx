import { GITHUB_URL, type ThemeMode } from '../data/showcaseData.ts';
import { CakeMark, CakeWord, GitHubIcon, MoonIcon, SunIcon } from './Icons.tsx';

interface HeaderProps {
  readonly theme: ThemeMode;
  readonly onToggleTheme: () => void;
}

const NAV_ITEMS: ReadonlyArray<{ readonly href: string; readonly label: string }> = [
  { href: '#surfaces', label: 'Surfaces' },
  { href: '#architecture', label: 'Architecture' },
  { href: '#verification', label: 'Verification' },
  { href: '#security', label: 'Security' },
  { href: '#deploy', label: 'Deploy' },
];

export function Header({ theme, onToggleTheme }: HeaderProps) {
  return (
    <header className="site-header">
      <div className="site-container site-header__inner">
        <a href="#top" className="site-brand" aria-label="Cake home">
          <CakeMark className="site-brand__mark" size={30} />
          <CakeWord className="site-brand__word" />
        </a>

        <nav className="site-nav" aria-label="Primary">
          {NAV_ITEMS.map((item) => (
            <a key={item.href} href={item.href} className="site-nav__link">
              {item.label}
            </a>
          ))}
        </nav>

        <div className="site-header__actions">
          <button
            type="button"
            className="theme-toggle"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light cream theme' : 'Switch to dark espresso theme'}
          >
            {theme === 'dark' ? <SunIcon size={15} /> : <MoonIcon size={15} />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>

          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            className="btn btn--sm btn--primary"
          >
            <GitHubIcon size={15} />
            <span>GitHub</span>
          </a>
        </div>
      </div>
    </header>
  );
}
