import { describe, it, expect } from 'vitest';
import { sortModelsNewestFirst } from './model-list-sort.util';

const ids = (payload: { data: Array<{ id: string }> }) => payload.data.map((m) => m.id);

describe('sortModelsNewestFirst', () => {
  it('sorts OpenAI shape by created seconds desc and keeps other fields', () => {
    const payload = {
      object: 'list',
      data: [
        { id: 'old', object: 'model', created: 100, owned_by: 'x' },
        { id: 'new', object: 'model', created: 300, owned_by: 'x' },
        { id: 'mid', object: 'model', created: 200, owned_by: 'x' },
      ],
    };
    const result = sortModelsNewestFirst(payload);
    expect(ids(result)).toEqual(['new', 'mid', 'old']);
    expect(result.object).toBe('list');
    expect(result.data[0]).toEqual({ id: 'new', object: 'model', created: 300, owned_by: 'x' });
  });

  it('sorts Anthropic shape by ISO created_at desc', () => {
    const payload = {
      data: [
        { id: 'a', type: 'model', display_name: 'A', created_at: '2025-02-19T00:00:00Z' },
        { id: 'c', type: 'model', display_name: 'C', created_at: '2025-10-01T00:00:00Z' },
        { id: 'b', type: 'model', display_name: 'B', created_at: '2025-05-22T00:00:00Z' },
      ],
      has_more: false,
    };
    const result = sortModelsNewestFirst(payload);
    expect(ids(result)).toEqual(['c', 'b', 'a']);
    expect((result as { has_more: boolean }).has_more).toBe(false);
  });

  it('puts undated models after dated ones, stable for ties and missing dates', () => {
    const payload = {
      data: [
        { id: 'u1' },
        { id: 't1', created: 50 },
        { id: 'u2', created_at: 'not-a-date' },
        { id: 't2', created: 50 },
        { id: 'new', created: 90 },
        { id: 'u3' },
      ],
    };
    expect(ids(sortModelsNewestFirst(payload))).toEqual(['new', 't1', 't2', 'u1', 'u2', 'u3']);
  });

  it('does not mutate the input', () => {
    const payload = { data: [{ id: 'a', created: 1 }, { id: 'b', created: 2 }] };
    sortModelsNewestFirst(payload);
    expect(ids(payload)).toEqual(['a', 'b']);
  });

  it('sorts bare arrays and `models` payloads (strings stay undated)', () => {
    expect(sortModelsNewestFirst(['s1', { id: 'x', created: 5 }, 's2'])).toEqual([{ id: 'x', created: 5 }, 's1', 's2']);
    expect(sortModelsNewestFirst({ models: [{ id: 'a', created: 1 }, { id: 'b', created: 2 }] })).toEqual({
      models: [{ id: 'b', created: 2 }, { id: 'a', created: 1 }],
    });
  });

  it('returns non-object or unknown payloads untouched', () => {
    const unknownShape = { foo: [{ created: 1 }, { created: 2 }] };
    expect(sortModelsNewestFirst(unknownShape)).toBe(unknownShape);
    expect(sortModelsNewestFirst(null)).toBeNull();
    expect(sortModelsNewestFirst('text')).toBe('text');
    expect(sortModelsNewestFirst(42)).toBe(42);
    expect(sortModelsNewestFirst(undefined)).toBeUndefined();
    const notArrayData = { data: 'x' };
    expect(sortModelsNewestFirst(notArrayData)).toBe(notArrayData);
  });
});
