import { afterEach, describe, expect, it } from 'vitest';
import { THEME_STORAGE_KEY, applyTheme, currentBaseTheme, nextTheme, readStoredTheme, storeTheme } from './theme';

describe('theme', () => {
  afterEach(() => {
    window.localStorage.clear();
    applyTheme('dark');
  });

  it('defaults to dark when nothing is stored or the value is unknown', () => {
    expect(readStoredTheme()).toBe('dark');
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    expect(readStoredTheme()).toBe('dark');
  });

  it('round-trips light and high-contrast themes through storage', () => {
    storeTheme('light');
    expect(readStoredTheme()).toBe('light');
    storeTheme('contrast');
    expect(readStoredTheme()).toBe('contrast');
  });

  it('cycles dark, light, high contrast and back to dark', () => {
    expect(nextTheme('dark')).toBe('light');
    expect(nextTheme('light')).toBe('contrast');
    expect(nextTheme('contrast')).toBe('dark');
  });

  it('sets data-theme and color-scheme on the root element', () => {
    applyTheme('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(currentBaseTheme()).toBe('light');
    applyTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('applies high contrast on the dark base and removes it again', () => {
    applyTheme('contrast');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('high');
    expect(currentBaseTheme()).toBe('dark');
    applyTheme('light');
    expect(document.documentElement.hasAttribute('data-contrast')).toBe(false);
  });
});
