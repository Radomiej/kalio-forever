export type KalioTheme = 'dark' | 'light' | 'contrast';

export const THEME_STORAGE_KEY = 'kalio:theme';
export const THEME_ORDER: readonly KalioTheme[] = ['dark', 'light', 'contrast'];
export const THEME_LABELS: Record<KalioTheme, string> = { dark: 'dark', light: 'light', contrast: 'high-contrast' };

function isTheme(value: unknown): value is KalioTheme {
  return typeof value === 'string' && (THEME_ORDER as readonly string[]).includes(value);
}

export function nextTheme(theme: KalioTheme): KalioTheme {
  return THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
}

export function readStoredTheme(): KalioTheme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(stored) ? stored : 'dark';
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

/** High contrast is the dark daisyUI theme plus `data-contrast="high"` token overrides. */
export function applyTheme(theme: KalioTheme): void {
  const root = document.documentElement;
  const base = theme === 'light' ? 'light' : 'dark';
  root.setAttribute('data-theme', base);
  if (theme === 'contrast') root.setAttribute('data-contrast', 'high');
  else root.removeAttribute('data-contrast');
  root.style.colorScheme = base;
}

/** The theme currently applied to the document. */
export function currentTheme(): KalioTheme {
  return document.documentElement.getAttribute('data-contrast') === 'high' ? 'contrast' : currentBaseTheme();
}

/** The daisyUI base (`dark` or `light`) currently applied to the document. */
export function currentBaseTheme(): 'dark' | 'light' {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}
