import { describe, it, expect, vi, beforeEach } from 'vitest';
import { VFSReadTool } from './vfs-read.tool';
import { VFSListTool } from './vfs-list.tool';
import { Reflector } from '@nestjs/core';
import type { VFSService } from '../../vfs/vfs.service';
import { TOOL_METADATA } from '../../../common/decorators/tool.decorator';
import { sanitizeToolResultContentForLLM } from '../../chat/llm-history.utils';
import { toolArgumentValidationError } from '../../chat/tool-argument-validation';
import type { ToolCallRequest } from '@kalio/types';

function makeRequest(toolName: string, args: Record<string, unknown> = {}, sessionId = 'sess-abc'): ToolCallRequest {
  return { callId: 'call-1', sessionId, toolName, args };
}

// ── VFSReadTool ───────────────────────────────────────────────────────────────

describe('VFSReadTool', () => {
  let tool: VFSReadTool;
  let vfs: Partial<VFSService>;

  beforeEach(() => {
    vfs = {
      readFile: vi.fn(),
    };
    tool = new VFSReadTool(vfs as VFSService);
  });

  describe('positive scenarios', () => {
    it('returns filePath and content for an existing file', async () => {
      (vfs.readFile as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-abc',
        filePath: 'notes.txt',
        content: 'Hello World',
      });

      const result = await tool.execute(makeRequest('vfs_read', { filePath: 'notes.txt' }));

      expect(result.filePath).toBe('notes.txt');
      expect(result.content).toBe('Hello World');
    });

    it('passes sessionId and filePath to VFSService.readFile', async () => {
      (vfs.readFile as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-abc',
        filePath: 'subdir/file.json',
        content: '{}',
      });

      await tool.execute(makeRequest('vfs_read', { filePath: 'subdir/file.json' }, 'sess-abc'));

      expect(vfs.readFile).toHaveBeenCalledWith('sess-abc', 'subdir/file.json');
    });
  });

  describe('edge cases', () => {
    it('handles file with multi-line content', async () => {
      const content = 'line1\nline2\nline3';
      (vfs.readFile as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-abc',
        filePath: 'multi.txt',
        content,
      });

      const result = await tool.execute(makeRequest('vfs_read', { filePath: 'multi.txt' }));

      expect(result.content).toBe(content);
    });

    it('handles empty file content', async () => {
      (vfs.readFile as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-abc',
        filePath: 'empty.txt',
        content: '',
      });

      const result = await tool.execute(makeRequest('vfs_read', { filePath: 'empty.txt' }));

      expect(result.content).toBe('');
    });
  });

  describe('negative scenarios', () => {
    it('propagates error when VFSService.readFile throws (file not found)', async () => {
      (vfs.readFile as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('ENOENT: no such file');
      });

      await expect(tool.execute(makeRequest('vfs_read', { filePath: 'missing.txt' }))).rejects.toThrow(
        'ENOENT: no such file',
      );
    });

    it('propagates path traversal error from VFSService', async () => {
      (vfs.readFile as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('PATH_TRAVERSAL_DENIED');
      });

      await expect(tool.execute(makeRequest('vfs_read', { filePath: '../../../etc/passwd' }))).rejects.toThrow(
        'PATH_TRAVERSAL_DENIED',
      );
    });
  });
});

// ── VFSReadTool line ranges (T-15) ─────────────────────────────────────────────

describe('VFSReadTool line ranges (T-15)', () => {
  const file = 'l1\r\nl2\nl3\nl4\nl5\n';
  let tool: VFSReadTool;

  beforeEach(() => {
    const vfs = { readFile: vi.fn(() => ({ sessionId: 'sess-abc', filePath: 'a.ts', content: file })) };
    tool = new VFSReadTool(vfs as unknown as VFSService);
  });
  const read = (args: Record<string, unknown>) => tool.execute(makeRequest('vfs_read', { filePath: 'a.ts', ...args }));

  it('reports the total line count on a whole read and keeps the whole content', async () => {
    expect(await read({})).toEqual({ filePath: 'a.ts', content: file, lines: 5 });
  });

  it('returns the requested inclusive range with its bounds', async () => {
    expect(await read({ startLine: 2, endLine: 3 })).toEqual({ filePath: 'a.ts', content: 'l2\nl3', lines: 5, startLine: 2, endLine: 3 });
  });

  it('accepts numeric strings and fs_read aliases', async () => {
    expect(await read({ start_line: '4', to: 5 })).toMatchObject({ content: 'l4\nl5\n', startLine: 4, endLine: 5 });
  });

  it('swaps a reversed range and clamps past the end, with a note', async () => {
    const swapped = await read({ startLine: 3, endLine: 2 });
    expect(swapped).toMatchObject({ content: 'l2\nl3', note: 'File has 5 lines; startLine and endLine were swapped.' });
    const clamped = await read({ startLine: 5, endLine: 99 });
    expect(clamped).toMatchObject({ content: 'l5\n', startLine: 5, endLine: 5, note: 'File has 5 lines; endLine 99 clamped to file length.' });
  });

  it('rejects a value that is not a number', async () => {
    await expect(read({ startLine: 'abc' })).rejects.toThrow('INVALID_LINE: startLine must be a number');
  });

  it('pages join back to the original file, CRLF included', async () => {
    const first = await read({ startLine: 1, endLine: 3 });
    const rest = await read({ startLine: 4 });
    expect(`${first.content}\n${rest.content}`).toBe(file);
  });

  it('declares the range parameters without numeric bounds', () => {
    const meta = new Reflector().get<{ parameters: { properties: Record<string, unknown> } }>(TOOL_METADATA, VFSReadTool);
    const props = meta.parameters.properties;
    expect(Object.keys(props)).toEqual(['filePath', 'startLine', 'endLine']);
    expect(JSON.stringify(props)).not.toMatch(/minimum|maximum/);
  });

  it('reads from one bound only, and an empty file is one empty line', async () => {
    expect(await read({ startLine: 5 })).toMatchObject({ content: 'l5\n', startLine: 5, endLine: 5 });
    expect(await read({ endLine: 1 })).toMatchObject({ content: 'l1\r', startLine: 1, endLine: 1 });
    const empty = new VFSReadTool({ readFile: vi.fn(() => ({ sessionId: 's', filePath: 'e', content: '' })) } as unknown as VFSService);
    expect(await empty.execute(makeRequest('vfs_read', { filePath: 'e' }))).toEqual({ filePath: 'e', content: '', lines: 1 });
  });

  it('keeps an unranged read unlimited (no 512KB cap) with exactly filePath, content and lines', async () => {
    const big = 'x'.repeat(600 * 1024);
    const bigTool = new VFSReadTool({ readFile: vi.fn(() => ({ sessionId: 's', filePath: 'b', content: big })) } as unknown as VFSService);
    const result = await bigTool.execute(makeRequest('vfs_read', { filePath: 'b' }));
    expect(Object.keys(result)).toEqual(['filePath', 'content', 'lines']);
    expect(result.content).toHaveLength(600 * 1024);
    await expect(bigTool.execute(makeRequest('vfs_read', { filePath: 'b', startLine: 1 }))).rejects.toThrow('RANGE_TOO_LARGE');
  });

  it('validates bounds before reading and keeps vfsSessionId precedence', async () => {
    const readFile = vi.fn(() => ({ sessionId: 's', filePath: 'a.ts', content: file }));
    const spied = new VFSReadTool({ readFile } as unknown as VFSService);
    await expect(spied.execute(makeRequest('vfs_read', { filePath: 'a.ts', endLine: {} }))).rejects.toThrow('INVALID_LINE: endLine must be a number');
    expect(readFile).not.toHaveBeenCalled();
    await spied.execute({ ...makeRequest('vfs_read', { filePath: 'a.ts', startLine: 2 }), vfsSessionId: 'shared' });
    expect(readFile).toHaveBeenCalledWith('shared', 'a.ts');
  });

  it('passes the dispatch schema check for integers and aliases, as fs_read does', () => {
    const schema = new Reflector().get<{ parameters: unknown }>(TOOL_METADATA, VFSReadTool).parameters;
    expect(toolArgumentValidationError(schema, { filePath: 'a.ts', startLine: 2, endLine: 9 })).toBeUndefined();
    expect(toolArgumentValidationError(schema, { filePath: 'a.ts', start_line: '2' })).toBeUndefined();
    // coerceTypes is off in dispatch: a numeric string under the canonical key is refused before execute.
    expect(toolArgumentValidationError(schema, { filePath: 'a.ts', startLine: '2' })).toContain('must be integer');
  });

  it('keeps lines and the returned range next to the cap marker in LLM history', async () => {
    const long = Array.from({ length: 4000 }, (_, index) => `line ${index + 1}`).join('\n');
    const longTool = new VFSReadTool({ readFile: vi.fn(() => ({ sessionId: 's', filePath: 'l', content: long })) } as unknown as VFSService);
    const whole = JSON.stringify(await longTool.execute(makeRequest('vfs_read', { filePath: 'l' })));
    const ranged = JSON.stringify(await longTool.execute(makeRequest('vfs_read', { filePath: 'l', startLine: 100, endLine: 3000 })));
    for (const projected of [sanitizeToolResultContentForLLM(whole), sanitizeToolResultContentForLLM(whole, { stringCap: 12800 })]) {
      const parsed = JSON.parse(projected) as Record<string, unknown>;
      expect(parsed['lines']).toBe(4000);
      expect(parsed['content']).toMatch(/\.\.\.\[truncated \d+ chars for context safety\]$/);
    }
    const page = JSON.parse(sanitizeToolResultContentForLLM(ranged)) as Record<string, unknown>;
    expect(page).toMatchObject({ lines: 4000, startLine: 100, endLine: 3000 });
    expect(page['content']).toMatch(/truncated/);
  });

  it('tells the model how to page in the tool description', () => {
    const meta = new Reflector().get<{ description: string }>(TOOL_METADATA, VFSReadTool);
    expect(meta.description).toContain('startLine/endLine');
    expect(meta.description).toContain('...[truncated');
  });
});

// ── VFSListTool ───────────────────────────────────────────────────────────────

describe('VFSListTool', () => {
  let tool: VFSListTool;
  let vfs: Partial<VFSService>;

  beforeEach(() => {
    vfs = {
      listFiles: vi.fn(),
    };
    tool = new VFSListTool(vfs as VFSService);
  });

  describe('positive scenarios', () => {
    it('returns sessionId and files list', async () => {
      (vfs.listFiles as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-abc',
        files: [
          { path: 'notes.txt', sizeBytes: 100, sessionId: 'sess-abc' },
          { path: 'data.json', sizeBytes: 200, sessionId: 'sess-abc' },
        ],
      });

      const result = await tool.execute(makeRequest('vfs_list'));

      expect(result.sessionId).toBe('sess-abc');
      expect(result.files).toHaveLength(2);
      expect(result.files[0]).toEqual({ path: 'notes.txt', sizeBytes: 100 });
      expect(result.files[1]).toEqual({ path: 'data.json', sizeBytes: 200 });
    });

    it('passes sessionId to VFSService.listFiles', async () => {
      (vfs.listFiles as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-xyz',
        files: [],
      });

      await tool.execute(makeRequest('vfs_list', {}, 'sess-xyz'));

      expect(vfs.listFiles).toHaveBeenCalledWith('sess-xyz');
    });
  });

  describe('edge cases', () => {
    it('returns empty files array when session has no files', async () => {
      (vfs.listFiles as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-abc',
        files: [],
      });

      const result = await tool.execute(makeRequest('vfs_list'));

      expect(result.files).toHaveLength(0);
    });

    it('only exposes path and sizeBytes (strips extra VFSFile fields)', async () => {
      (vfs.listFiles as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionId: 'sess-abc',
        files: [{ path: 'file.txt', sizeBytes: 42, sessionId: 'sess-abc', extra: 'should-not-appear' }],
      });

      const result = await tool.execute(makeRequest('vfs_list'));

      const file = result.files[0];
      expect(Object.keys(file)).toStrictEqual(['path', 'sizeBytes']);
    });
  });

  describe('negative scenarios', () => {
    it('propagates error when VFSService.listFiles throws', async () => {
      (vfs.listFiles as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('VFS_IO_ERROR');
      });

      await expect(tool.execute(makeRequest('vfs_list'))).rejects.toThrow('VFS_IO_ERROR');
    });
  });
});
