import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { parseDuckDuckGoHtml, unwrapDuckDuckGoUrl, DuckDuckGoBlockedError } from './duckduckgo-search';

const fixture = readFileSync(join(__dirname, '__fixtures__', 'ddg-results.html'), 'utf8');

describe('unwrapDuckDuckGoUrl', () => {
  it('extracts the uddg target from a protocol-relative redirect', () => {
    expect(unwrapDuckDuckGoUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.example%2Fp%3Fq%3D1&rut=x')).toBe('https://a.example/p?q=1');
  });
  it('returns direct urls unchanged', () => {
    expect(unwrapDuckDuckGoUrl('https://example.org/x')).toBe('https://example.org/x');
  });
});

describe('parseDuckDuckGoHtml', () => {
  it('parses title, unwrapped url and snippet, decoding entities and stripping tags', () => {
    const results = parseDuckDuckGoHtml(fixture, 10);
    expect(results).toHaveLength(3);
    expect(results[0]).toEqual({
      title: 'Documentation - Generics',
      url: 'https://www.typescriptlang.org/docs/handbook/generics.html',
      snippet: 'Types which take other types & generics let you write reusable code.',
    });
    expect(results[1].title).toBe("Direct link 'quoted'");
    expect(results[1].url).toBe('https://example.org/direct?x=1');
    expect(results[2]).toMatchObject({ url: 'https://no-snippet.example/', snippet: '' });
  });
  it('honours the limit', () => {
    expect(parseDuckDuckGoHtml(fixture, 2)).toHaveLength(2);
  });
  it('returns an empty list for a page without results', () => {
    expect(parseDuckDuckGoHtml('<html><body>No results</body></html>', 5)).toEqual([]);
  });
  it('exports a dedicated blocked error', () => {
    expect(new DuckDuckGoBlockedError('x')).toBeInstanceOf(Error);
  });
});