import { useEffect, useState } from 'react';
import { currentBaseTheme } from './theme';

/** Re-renders when the document switches between the dark and light daisyUI bases. */
export function useBaseTheme(): 'dark' | 'light' {
  const [base, setBase] = useState(currentBaseTheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setBase(currentBaseTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return base;
}
