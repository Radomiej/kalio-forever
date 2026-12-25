import { useState } from 'react';
import { Contrast, Moon, Sun } from 'lucide-react';
import { THEME_LABELS, applyTheme, nextTheme, readStoredTheme, storeTheme, type KalioTheme } from './theme';

const NEXT_ICON: Record<KalioTheme, typeof Sun> = { light: Sun, contrast: Contrast, dark: Moon };

export function ThemeToggle() {
  const [theme, setTheme] = useState<KalioTheme>(readStoredTheme);
  const next = nextTheme(theme);
  const label = `Switch to ${THEME_LABELS[next]} theme`;
  const Icon = NEXT_ICON[next];

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm w-10 h-10 p-0 flex items-center justify-center tooltip tooltip-right text-base-content/60 hover:text-primary"
      data-tip={label}
      aria-label={label}
      title={label}
      data-testid="nav-theme-toggle"
      onClick={() => {
        applyTheme(next);
        storeTheme(next);
        setTheme(next);
      }}
    >
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}
