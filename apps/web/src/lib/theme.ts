export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'cake.theme';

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
 * Applies the selected theme to `<html>` and persists it to localStorage.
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
}
