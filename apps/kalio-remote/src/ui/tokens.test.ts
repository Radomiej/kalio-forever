/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import remote from './tokens.css?raw';
import web from '../../../kalio-web/src/styles/tokens.css?raw';

function colours(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const block = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...block.matchAll(/(--color-[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name!, value!]));
}

describe('Remote theme tokens', () => {
  it.each(['[data-theme="dark"]', '[data-theme="light"]', '[data-contrast="high"]'])('match the Kalio web theme for %s', selector => {
    const own = colours(remote, selector);
    expect(Object.keys(own).length).toBeGreaterThan(8);
    expect(colours(web, selector)).toMatchObject(own);
  });
});
