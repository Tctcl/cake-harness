export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'cake.theme';
let systemMediaBound = false;

/**
 * Syncs `<meta name="theme-color">` with the active computed `--cake-bg` token.
 */
export function syncMetaThemeColor(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }
  const applyComputedColor = (): boolean => {
    const computedBg = window
      .getComputedStyle(document.documentElement)
      .getPropertyValue('--cake-bg')
      .trim();
    if (!computedBg) {
      return false;
    }
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', computedBg);
    return true;
  };

  if (!applyComputedColor()) {
    window.requestAnimationFrame(() => {
      applyComputedColor();
    });
  }
}

function ensureSystemThemeListener(): void {
  if (systemMediaBound || typeof window === 'undefined' || !window.matchMedia) {
    return;
  }
  systemMediaBound = true;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (): void => {
    if (getStoredTheme() === 'system') {
      syncMetaThemeColor();
    }
  };
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', onChange);
  }
}

/**
 * Reads the persisted theme preference from localStorage.
 */
export function getStoredTheme(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return 'system';
}

/**
 * Applies the selected theme to `<html>`, updates `<meta name="theme-color">`,
 * and persists the preference to localStorage.
 */
export function applyTheme(theme: ThemePreference): void {
  if (theme === 'system') {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = theme;
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore storage access errors.
  }

  ensureSystemThemeListener();
  syncMetaThemeColor();
}
