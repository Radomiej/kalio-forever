export type KalioTheme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'kalio:theme';

export function readStoredTheme(): KalioTheme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch (error) {
    console.warn('[theme] Could not read the stored theme; using dark.', error);
    return 'dark';
  }
}

export function storeTheme(theme: KalioTheme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch (error) {
    console.warn('[theme] Could not store the theme; it applies to this tab only.', error);
  }
}

export function applyTheme(theme: KalioTheme): void {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
}
