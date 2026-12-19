import { describe, expect, it } from 'vitest';
import { responsesRequestFingerprint } from './openai-responses.fingerprint';

describe('responsesRequestFingerprint (T-77 prefix debug)', () => {
  const body = (system: string, extra: Array<Record<string, unknown>> = []) => JSON.stringify({
    tools: [{ type: 'function', name: 'vfs_read', parameters: {} }],
    input: [{ role: 'system', content: system }, { role: 'user', content: 'build' }, ...extra],
  });

  it('keeps the hashes of unchanged parts and shows the first part that changed', () => {
    const a = responsesRequestFingerprint(body('sys v1'));
    const b = responsesRequestFingerprint(body('sys v2', [{ type: 'function_call', call_id: 'c1', name: 'vfs_read', arguments: '{}' }]));
    const parts = (line: string) => line.split(' ');
    expect(parts(a)[0]).toBe(parts(b)[0]);
    expect(parts(a)[1]).not.toBe(parts(b)[1]);
    expect(parts(a)[2]).toBe(parts(b)[2]);
    expect(b).toContain('2:function_call:c1=');
  });

  it('never includes the contents of the request', () => {
    const line = responsesRequestFingerprint(body('SECRET-SYSTEM-TEXT'));
    expect(line).not.toContain('SECRET');
    expect(line).not.toContain('build');
  });
});
