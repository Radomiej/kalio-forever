import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import { sanitizeToolResultContentForLLM } from './llm-history.utils';
import { activeToolResultCap, projectActiveToolResults } from './tool-result-projection.utils';

const read = (id: string, turnId: string | undefined, content: string, extra: Record<string, unknown> = {}): ChatMessage => ({
  id, sessionId: 's', role: 'tool_result', toolCallId: `call-${id}`, turnId, createdAt: 1,
  content: JSON.stringify({ filePath: `${id}.md`, content, ...extra }),
});
const words = (chars: number) => 'lorem ipsum '.repeat(Math.ceil(chars / 12)).slice(0, chars);

describe('activeToolResultCap (T-13)', () => {
  it('scales with the context window and falls back to strict for an unusable window', () => {
    expect(activeToolResultCap(32_000)).toBe(12_800);
    expect(activeToolResultCap(4_000)).toBe(1_600);
    expect(activeToolResultCap(1_000_000)).toBe(48_000);
    expect(activeToolResultCap(Number.NaN)).toBeNull();
    expect(activeToolResultCap(0)).toBeNull();
  });
});

describe('sanitizeToolResultContentForLLM wide mode (T-13)', () => {
  it('cuts a long string at the wide cap with the true omitted count and keeps the row valid JSON', () => {
    const out = sanitizeToolResultContentForLLM(JSON.stringify({ content: words(20_000), status: 'done' }), { stringCap: 12_800 });
    const parsed = JSON.parse(out) as { content: string; status: string };
    expect(parsed.content.startsWith(words(12_800))).toBe(true);
    expect(parsed.content).toContain('[truncated 7200 chars for context safety]');
    expect(parsed.status).toBe('done');
  });

  it('has no row cap, so several mid-size fields stay parseable', () => {
    const raw = JSON.stringify({ a: words(1_400), b: words(1_400), c: words(1_400) });
    expect(sanitizeToolResultContentForLLM(raw)).toMatch(/^\[tool result truncated/);
    expect(JSON.parse(sanitizeToolResultContentForLLM(raw, { stringCap: 12_800 }))).toEqual(JSON.parse(raw));
  });

  it('keeps binary-looking strings, data URLs and image references at the strict marker or cap', () => {
    const b64 = 'QUJD'.repeat(2_500);
    const b64url = 'QU-_'.repeat(2_500);
    const out = JSON.parse(sanitizeToolResultContentForLLM(JSON.stringify({
      b64, b64url, image_url: 'data:image/png;base64,AAAA', path: 'images/a.png',
    }), { stringCap: 12_800 })) as Record<string, string>;
    expect(out['b64']).toContain('[truncated 8500 chars');
    expect(out['b64url']).toContain('[truncated 8500 chars');
    expect(out['image_url']).toBe('[inline binary omitted; path=images/a.png]');
    expect(sanitizeToolResultContentForLLM(b64, { stringCap: 12_800 })).toContain('[truncated 8500 chars');
  });

  it('truncates non-JSON text at the wide cap', () => {
    const out = sanitizeToolResultContentForLLM(words(20_000), { stringCap: 12_800 });
    expect(out).toBe(`${words(12_800)}...[truncated 7200 chars for context safety]`);
  });
});

describe('projectActiveToolResults (T-13)', () => {
  it('gives the whole design notes of the running turn and leaves earlier turns strict (F1, F4)', () => {
    const notes = words(2_334);
    const rows = [read('old', 'turn-0', words(5_000)), read('notes', 'turn-1', notes)];
    const map = projectActiveToolResults(rows, { activeTurnId: 'turn-1', contextWindowSize: 32_000 });
    expect(map.has('old')).toBe(false);
    expect((JSON.parse(map.get('notes') ?? '{}') as { content: string }).content).toBe(notes);
  });

  it('keeps the newest reads wide within one aggregate budget and makes older ones byte-equal strict (F3)', () => {
    const rows = ['r1', 'r2', 'r3', 'r4'].map((id) => read(id, 't', words(12_000)));
    const wideOf = (index: number) => sanitizeToolResultContentForLLM(rows[index]!.content, { stringCap: 12_800 });
    const wide = wideOf(3);
    expect(2 * wide.length).toBeLessThanOrEqual(25_600);
    expect(3 * wide.length).toBeGreaterThan(25_600);
    const map = projectActiveToolResults(rows, { activeTurnId: 't', contextWindowSize: 32_000 });
    expect(map.get('r4')).toBe(wide);
    expect(map.get('r3')).toBe(wideOf(2));
    const remaining = 25_600 - 2 * wide.length;
    for (const id of ['r1', 'r2']) {
      const chosen = map.get(id) ?? '';
      const raw = rows.find((row) => row.id === id)!.content;
      expect(chosen === sanitizeToolResultContentForLLM(raw) || chosen.length <= remaining).toBe(true);
    }
    expect(map.get('r1')).toBe(sanitizeToolResultContentForLLM(rows[0]!.content));
  });

  it('steps a large multi-field row down to an intermediate tier above the strict cap (F14)', () => {
    const report = { id: 'r', turnId: 't', role: 'tool_result', sessionId: 's', toolCallId: 'c', createdAt: 1,
      content: JSON.stringify({ summary: words(10_000), decisions: words(10_000), details: words(10_000) }) } satisfies ChatMessage;
    const parsed = JSON.parse(projectActiveToolResults([report], { activeTurnId: 't', contextWindowSize: 32_000 }).get('r') ?? '{}') as Record<string, string>;
    expect(parsed['summary']).toContain('[truncated 3600 chars');
    expect(parsed['details']!.length).toBeGreaterThan(1_500);
  });

  it('projects nothing for Devin ACP, an unusable window or no running turn (F5, F6)', () => {
    const rows = [read('a', 't', words(5_000))];
    expect(projectActiveToolResults(rows, { activeTurnId: 't', contextWindowSize: 32_000, devinAcp: true }).size).toBe(0);
    expect(projectActiveToolResults(rows, { activeTurnId: 't', contextWindowSize: Number.NaN }).size).toBe(0);
    expect(projectActiveToolResults(rows, { contextWindowSize: 32_000 }).size).toBe(0);
  });

  it('is deterministic for same-timestamp parallel reads', () => {
    const rows = [read('p1', 't', words(20_000)), read('p2', 't', words(20_000))];
    const first = projectActiveToolResults(rows, { activeTurnId: 't', contextWindowSize: 32_000 });
    expect(projectActiveToolResults(rows, { activeTurnId: 't', contextWindowSize: 32_000 })).toEqual(first);
  });
});
