import { describe, expect, it, vi } from 'vitest';
import type { ToolCallRequest } from '@kalio/types';
import type { VFSService } from '../../vfs/vfs.service';
import { LineSearch } from './line-search';
import { VFSGrepSearchTool } from './vfs-search.tools';

const FREEZING_PATTERN = '(a+)+$';
const FREEZING_LINE = `${'a'.repeat(60)}b`;

describe('X1: a slow pattern cannot freeze Kalio', () => {
  it('skips the file where the pattern is too slow, searches the others and says so', async () => {
    const files: Record<string, string> = { 'min.js': FREEZING_LINE, 'notes.md': 'first\nxaaa' };
    const vfs = { listFiles: vi.fn(() => ({ sessionId: 's', files: Object.keys(files).map((path) => ({ path, sizeBytes: 1 })) })),
      readFile: vi.fn((_session: string, path: string) => ({ content: files[path] })) } as unknown as VFSService;
    const request = { callId: 'c', sessionId: 's', toolName: 'vfs_grep_search', args: { query: FREEZING_PATTERN, isRegexp: true } } as ToolCallRequest;

    const startedAt = performance.now();
    const result = await new VFSGrepSearchTool(vfs).execute(request);

    expect(performance.now() - startedAt).toBeLessThan(3_000);
    expect(result.matches).toEqual([{ file: 'notes.md', line: 2, text: 'xaaa' }]);
    expect(result.skippedFiles).toEqual(['min.js']);
    expect(result.note).toContain('Incomplete search');
  }, 10_000);

  it('ends the whole search at its time limit', async () => {
    const search = new LineSearch(FREEZING_PATTERN, true, 20, 50);
    let searched = 0;
    while (!search.outOfTime && searched < 100) { await search.find(`f${searched++}`, FREEZING_LINE, 5); }
    expect(searched).toBeLessThan(10);
    expect(search.limits().note).toContain('time limit');
  });

  it('lets other work run between files', async () => {
    const search = new LineSearch('x', false);
    let otherWork = false;
    setImmediate(() => { otherWork = true; });
    const until = performance.now() + 60;
    while (performance.now() < until) await search.find('f', 'no match here', 5);
    expect(otherWork).toBe(true);
  });

  it('finds plain text literally and reports nothing for a complete search', async () => {
    const search = new LineSearch('a.b', false);
    expect(await search.find('f', 'axb\nA.B', 5)).toEqual([{ line: 2, text: 'A.B' }]);
    expect(search.limits()).toEqual({});
  });
});
