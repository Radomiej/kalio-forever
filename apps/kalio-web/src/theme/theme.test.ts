import { afterEach, describe, expect, it } from 'vitest';
import { THEME_STORAGE_KEY, applyTheme, readStoredTheme, storeTheme } from './theme';

describe('theme', () => {
  afterEach(() => window.localStorage.clear());

  it('defaults to dark when nothing is stored or the value is unknown', () => {
    expect(readStoredTheme()).toBe('dark');
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    expect(readStoredTheme()).toBe('dark');
  });

  it('round-trips the light theme through storage', () => {
    storeTheme('light');
    expect(readStoredTheme()).toBe('light');
  });

  it('sets data-theme and color-scheme on the root element', () => {
    applyTheme('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    applyTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
