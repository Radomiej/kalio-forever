import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeToggle } from './ThemeToggle';
import { THEME_STORAGE_KEY, applyTheme } from './theme';

describe('ThemeToggle', () => {
  afterEach(() => {
    window.localStorage.clear();
    applyTheme('dark');
  });

  it('cycles dark → light → high contrast → dark and persists each step', () => {
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    fireEvent.click(screen.getByRole('button', { name: 'Switch to high-contrast theme' }));
    expect(document.documentElement.getAttribute('data-contrast')).toBe('high');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('contrast');

    fireEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.hasAttribute('data-contrast')).toBe(false);
  });

  it('keeps two switches on the same theme', async () => {
    render(<><ThemeToggle /><ThemeToggle /></>);
    fireEvent.click(screen.getAllByRole('button', { name: 'Switch to light theme' })[0]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Switch to high-contrast theme' })).toHaveLength(2));

    fireEvent.click(screen.getAllByRole('button', { name: 'Switch to high-contrast theme' })[1]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Switch to dark theme' })).toHaveLength(2));
  });
});
