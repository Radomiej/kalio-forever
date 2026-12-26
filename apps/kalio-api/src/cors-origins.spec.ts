import { describe, expect, it } from 'vitest';
import { normalizeCorsOrigins } from './cors-origins';

describe('normalizeCorsOrigins', () => {
  it.each([undefined, '', '*'])('allows only this computer when the setting is %j', (configured) => {
    const [pattern, ...rest] = normalizeCorsOrigins(configured) as RegExp[];
    expect(rest).toEqual([]);
    for (const own of ['http://localhost:5188', 'http://127.0.0.1', 'https://[::1]:8443']) expect(pattern.test(own)).toBe(true);
    for (const foreign of ['https://example.com', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'null']) expect(pattern.test(foreign)).toBe(false);
  });

  it('drops a wildcard next to explicit origins', () => {
    expect(normalizeCorsOrigins('*,http://example.com/')).toEqual(['http://example.com']);
  });

  it('expands localhost origins with 127.0.0.1 aliases', () => {
    expect(normalizeCorsOrigins('http://localhost:5188')).toEqual([
      'http://localhost:5188',
      'http://127.0.0.1:5188',
    ]);
  });

  it('expands 127.0.0.1 origins with localhost aliases', () => {
    expect(normalizeCorsOrigins('http://127.0.0.1:5188')).toEqual([
      'http://127.0.0.1:5188',
      'http://localhost:5188',
    ]);
  });

  it('preserves multiple explicit origins without duplication', () => {
    expect(normalizeCorsOrigins('http://localhost:5188, http://127.0.0.1:5188, http://example.com')).toEqual([
      'http://localhost:5188',
      'http://127.0.0.1:5188',
      'http://example.com',
    ]);
  });
});
