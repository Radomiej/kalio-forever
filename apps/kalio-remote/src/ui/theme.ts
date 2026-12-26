export type Theme = 'dark' | 'light' | 'contrast';
export const THEMES: ReadonlyArray<{ id: Theme; label: string }> = [
  { id: 'dark', label: 'Dark' }, { id: 'light', label: 'Light' }, { id: 'contrast', label: 'High contrast' },
];
const KEY = 'kalio-remote:theme';

/** Only the theme is stored in the browser; credentials never are. */
export function readTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(KEY);
    return THEMES.find(theme => theme.id === stored)?.id ?? 'dark';
  } catch (error) {
    console.warn('[remote] Could not read the stored theme; using dark.', error);
    return 'dark';
  }
}
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  const base = theme === 'light' ? 'light' : 'dark';
  root.dataset.theme = base;
  if (theme === 'contrast') root.dataset.contrast = 'high'; else delete root.dataset.contrast;
  root.style.colorScheme = base;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#ffffff' : theme === 'contrast' ? '#050505' : '#151a20');
  try {
    window.localStorage.setItem(KEY, theme);
  } catch (error) {
    console.warn('[remote] Could not store the theme; it lasts until reload.', error);
  }
}
