import { beforeEach, describe, expect, it } from 'vitest';
import { readArchitectView, saveArchitectView } from './architectViewMemory';

describe('architectViewMemory', () => {
  beforeEach(() => sessionStorage.clear());

  it('restores the camera saved for a schema', () => {
    saveArchitectView('schema-a', { pan: { x: 12, y: -40 }, zoom: 0.5 });
    expect(readArchitectView('schema-a')).toEqual({ pan: { x: 12, y: -40 }, zoom: 0.5 });
    expect(readArchitectView('schema-b')).toBeNull();
  });

  it('clamps a stored zoom and ignores malformed entries', () => {
    saveArchitectView('schema-a', { pan: { x: 0, y: 0 }, zoom: 9 });
    expect(readArchitectView('schema-a')?.zoom).toBe(1.6);

    sessionStorage.setItem('kalio:architect-view', JSON.stringify({ 'schema-b': { pan: { x: 'no' }, zoom: 1 } }));
    expect(readArchitectView('schema-b')).toBeNull();

    sessionStorage.setItem('kalio:architect-view', '{not json');
    expect(readArchitectView('schema-a')).toBeNull();
  });
});
