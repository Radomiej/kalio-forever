import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FsReadTool } from './fs-read.tool';
import { FsListTool } from './fs-list.tool';
import { FsWriteTool } from './fs-write.tool';
import type { AllowedPathsService } from '../../allowed-paths/allowed-paths.service';
import type { ToolCallRequest } from '@kalio/types';
import { Reflector } from '@nestjs/core';
import { TOOL_METADATA } from '../../../common/decorators/tool.decorator';
import * as nodepath from 'node:path';
import type { VFSService } from '../../vfs/vfs.service';

const projectVfs = { resolveFilesystemPath: async (_sessionId: string, path: string) => ({ path: nodepath.resolve(path) }) } as VFSService;

vi.mock('node:fs', () => ({
  existsSync: vi.fn(),
  statSync: vi.fn(),
  readFileSync: vi.fn(),
  readdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

import * as nodefs from 'node:fs';

function makeRequest(toolName: string, args: Record<string, unknown> = {}, sessionId = 'sess-abc'): ToolCallRequest {
  return { callId: 'call-1', sessionId, toolName, args };
}

const ALLOWED_DIR = '/projects/myapp';

// ── FsReadTool ────────────────────────────────────────────────────────────────

describe('FsReadTool', () => {
  let tool: FsReadTool;
  let allowedPaths: Partial<AllowedPathsService>;

  beforeEach(() => {
    vi.clearAllMocks();
    allowedPaths = {
      isAllowed: vi.fn().mockResolvedValue(true),
    };
    tool = new FsReadTool(allowedPaths as AllowedPathsService, projectVfs);
  });

  describe('positive scenarios', () => {
    it('returns path, content and line count for an allowed file', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 100 } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readFileSync).mockReturnValue('line1\nline2\nline3');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/hello.ts` }));

      expect(result.content).toBe('line1\nline2\nline3');
      expect(result.lines).toBe(3);
    });

    it('returns line slice when startLine and endLine are provided', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 100 } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readFileSync).mockReturnValue('a\nb\nc\nd\ne');

      const result = await tool.execute(
        makeRequest('fs_read', { path: `${ALLOWED_DIR}/file.ts`, startLine: 2, endLine: 4 }),
      );

      expect(result.content).toBe('b\nc\nd');
      expect(result.lines).toBe(5);
    });

    it('uses 1 as default startLine when only endLine is given', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 100 } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readFileSync).mockReturnValue('x\ny\nz');

      const result = await tool.execute(
        makeRequest('fs_read', { path: `${ALLOWED_DIR}/file.ts`, endLine: 2 }),
      );

      expect(result.content).toBe('x\ny');
    });
  });

  describe('edge cases', () => {
    it('returns whole file when no startLine/endLine given', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 50 } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readFileSync).mockReturnValue('only line');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/single.txt` }));

      expect(result.content).toBe('only line');
    });
  });

  describe('negative scenarios', () => {
    it('throws ACCESS_DENIED when path is not in allowed roots', async () => {
      (allowedPaths.isAllowed as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      await expect(
        tool.execute(makeRequest('fs_read', { path: '/etc/passwd' })),
      ).rejects.toThrow('ACCESS_DENIED');
    });

    it('throws NOT_FOUND when file does not exist', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(false);

      await expect(
        tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/missing.ts` })),
      ).rejects.toThrow('NOT_FOUND');
    });

    it('throws NOT_A_FILE when path is a directory', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => false, size: 0 } as ReturnType<typeof nodefs.statSync>);

      await expect(
        tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/somedir` })),
      ).rejects.toThrow('NOT_A_FILE');
      await expect(
        tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/somedir` })),
      ).rejects.toThrow('Use fs_list for directories.');
    });

    it('throws FILE_TOO_LARGE when file exceeds 512KB', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({
        isFile: () => true,
        size: 600 * 1024,
      } as ReturnType<typeof nodefs.statSync>);

      await expect(
        tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/huge.bin` })),
      ).rejects.toThrow('pass startLine/endLine');
    });

    it('reads a line range from a file larger than 512KB', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 2 * 1024 * 1024 } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readFileSync).mockReturnValue('a\nb\nc\nd');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/big.md`, startLine: 2, endLine: 3 }));

      expect(result).toMatchObject({ content: 'b\nc', startLine: 2, endLine: 3, lines: 4 });
    });

    it('rejects a range whose slice exceeds 512KB', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 2 * 1024 * 1024 } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readFileSync).mockReturnValue(`${'x'.repeat(600 * 1024)}\nend`);

      await expect(
        tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/big.md`, startLine: 1, endLine: 1 })),
      ).rejects.toThrow('RANGE_TOO_LARGE');
    });

    it('rejects ranged reads of files over 32MB', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 40 * 1024 * 1024 } as ReturnType<typeof nodefs.statSync>);

      await expect(
        tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/huge.bin`, startLine: 1, endLine: 5 })),
      ).rejects.toThrow('32MB');
    });

    /**
     * Line bounds are lenient: an agent that guesses a range past the end of the file
     * still gets the content, and the clamp is reported in `note` so truncation is
     * never silent (the original BUG-7 concern).
     */
    function mockFile(content: string): void {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isFile: () => true, size: 50 } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readFileSync).mockReturnValue(content);
    }

    it('clamps endLine past the end of the file and reports it', async () => {
      mockFile('line1\nline2');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 1, endLine: 999 }));

      expect(result.content).toBe('line1\nline2');
      expect(result).toMatchObject({ lines: 2, startLine: 1, endLine: 2 });
      expect(result.note).toContain('clamped');
    });

    it('returns the last line when startLine is past the end of the file and reports it', async () => {
      mockFile('line1\nline2');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 5 }));

      expect(result.content).toBe('line2');
      expect(result).toMatchObject({ lines: 2, startLine: 2, endLine: 2 });
      expect(result.note).toContain('past the end');
    });

    it('swaps a reversed range and reports it', async () => {
      mockFile('line1\nline2\nline3');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 3, endLine: 2 }));

      expect(result.content).toBe('line2\nline3');
      expect(result.note).toContain('swapped');
    });

    it.each([
      { label: 'zero startLine becomes 1', args: { startLine: 0, endLine: 1 }, content: 'line1' },
      { label: 'negative startLine becomes 1', args: { startLine: -1, endLine: 2 }, content: 'line1\nline2' },
      { label: 'fractional bounds are floored', args: { startLine: 1.5, endLine: 2.9 }, content: 'line1\nline2' },
      { label: 'numeric strings are accepted', args: { startLine: '2', endLine: ' 3 ' }, content: 'line2\nline3' },
      { label: 'snake_case aliases are accepted', args: { start_line: 2, end_line: 2 }, content: 'line2' },
    ])('accepts imprecise line bounds: $label', async ({ args, content }) => {
      mockFile('line1\nline2\nline3');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, ...args }));

      expect(result.content).toBe(content);
    });

    it('omits note when the requested range fits the file', async () => {
      mockFile('line1\nline2\nline3');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 2, endLine: 3 }));

      expect(result.content).toBe('line2\nline3');
      expect(result.note).toBeUndefined();
    });

    it('rejects a line bound that is not a number at all', async () => {
      mockFile('line1\nline2\nline3');

      await expect(
        tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 'abc' })),
      ).rejects.toThrow('INVALID_LINE');
    });

    // Characterization before the T-15 helper extraction: exact strings and shapes must not move.
    it('reports both clamp notes together with the exact wording', async () => {
      mockFile('line1\nline2');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 5, endLine: 9 }));

      expect(result).toEqual({
        path: expect.any(String), content: 'line2', lines: 2, startLine: 2, endLine: 2,
        note: 'File has 2 lines; startLine 5 is past the end of the file; returned the last line; endLine 9 clamped to file length.',
      });
    });

    it('does not count a trailing newline as a line (T-24)', async () => {
      mockFile('line1\nline2\n');

      expect(await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts` }))).toMatchObject({ lines: 2 });
      expect(await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 2, endLine: 3 })))
        .toMatchObject({ content: 'line2\n', lines: 2, startLine: 2, endLine: 2, note: 'File has 2 lines; endLine 3 clamped to file length.' });
    });

    it('reports a swap with the exact wording', async () => {
      mockFile('line1\nline2\nline3');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: 3, endLine: 2 }));

      expect(result.note).toBe('File has 3 lines; startLine and endLine were swapped.');
    });

    it('treats null and empty-string bounds as absent and returns exactly path, content and lines', async () => {
      mockFile('line1\nline2');

      const result = await tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, startLine: null, endLine: '' }));

      expect(Object.keys(result).sort()).toEqual(['content', 'lines', 'path']);
      expect(result).toMatchObject({ content: 'line1\nline2', lines: 2 });
    });

    it('names the bound and the range in the error messages', async () => {
      mockFile('line1');
      await expect(tool.execute(makeRequest('fs_read', { path: `${ALLOWED_DIR}/f.ts`, end_line: {} })))
        .rejects.toThrow('INVALID_LINE: endLine must be a number');
    });
  });
});

// ── FsListTool ────────────────────────────────────────────────────────────────

describe('FsListTool', () => {
  let tool: FsListTool;
  let allowedPaths: Partial<AllowedPathsService>;

  beforeEach(() => {
    vi.clearAllMocks();
    allowedPaths = {
      isAllowed: vi.fn().mockResolvedValue(true),
    };
    tool = new FsListTool(allowedPaths as AllowedPathsService, projectVfs);
  });

  describe('positive scenarios', () => {
    it('returns entries for a flat directory (non-recursive)', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      // First call: statSync for the dir itself → isDirectory
      // Second call: statSync for 'file.ts' entry → isFile
      // Third call: statSync for 'sub' entry → isDirectory (then depth>maxDepth so no recursion)
      vi.mocked(nodefs.statSync)
        .mockReturnValueOnce({ isDirectory: () => true } as ReturnType<typeof nodefs.statSync>)
        .mockReturnValueOnce({ isDirectory: () => false, isFile: () => true, size: 50 } as ReturnType<typeof nodefs.statSync>)
        .mockReturnValueOnce({ isDirectory: () => true, isFile: () => false, size: 0 } as ReturnType<typeof nodefs.statSync>);

      vi.mocked(nodefs.readdirSync).mockReturnValue(
        ['file.ts', 'sub'] as unknown as ReturnType<typeof nodefs.readdirSync>,
      );

      const result = await tool.execute(makeRequest('fs_list', { path: ALLOWED_DIR }));

      expect(result.path).toBeTruthy();
      expect(result.entries.length).toBeGreaterThan(0);
    });

    it('returns absolute resolved path in result', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isDirectory: () => true } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readdirSync).mockReturnValue([] as unknown as ReturnType<typeof nodefs.readdirSync>);

      const result = await tool.execute(makeRequest('fs_list', { path: ALLOWED_DIR }));

      expect(result.path).toBeTruthy();
      expect(typeof result.path).toBe('string');
    });

    it('skips generated directories during recursive listing by default', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockImplementation((target) => {
        const normalizedTarget = String(target).replace(/\\/g, '/');
        if (
          normalizedTarget.endsWith(ALLOWED_DIR)
          || normalizedTarget.endsWith(`${ALLOWED_DIR}/node_modules`)
          || normalizedTarget.endsWith(`${ALLOWED_DIR}/src`)
        ) {
          return { isDirectory: () => true, isFile: () => false, size: 0 } as ReturnType<typeof nodefs.statSync>;
        }
        if (
          normalizedTarget.endsWith(`${ALLOWED_DIR}/node_modules/left-pad.js`)
          || normalizedTarget.endsWith(`${ALLOWED_DIR}/src/app.ts`)
        ) {
          return { isDirectory: () => false, isFile: () => true, size: 12 } as ReturnType<typeof nodefs.statSync>;
        }
        throw new Error(`Unexpected stat target: ${normalizedTarget}`);
      });
      vi.mocked(nodefs.readdirSync).mockImplementation((target) => {
        const normalizedTarget = String(target).replace(/\\/g, '/');
        if (normalizedTarget.endsWith(ALLOWED_DIR)) {
          return ['node_modules', 'src'] as unknown as ReturnType<typeof nodefs.readdirSync>;
        }
        if (normalizedTarget.endsWith(`${ALLOWED_DIR}/node_modules`)) {
          return ['left-pad.js'] as unknown as ReturnType<typeof nodefs.readdirSync>;
        }
        if (normalizedTarget.endsWith(`${ALLOWED_DIR}/src`)) {
          return ['app.ts'] as unknown as ReturnType<typeof nodefs.readdirSync>;
        }
        return [] as unknown as ReturnType<typeof nodefs.readdirSync>;
      });

      const result = await tool.execute(makeRequest('fs_list', { path: ALLOWED_DIR, recursive: true }));

      expect(result.entries).toEqual([
        { path: 'src', type: 'directory' },
        { path: 'src/app.ts', type: 'file', sizeBytes: 12 },
      ]);
      const traversedDirs = (nodefs.readdirSync as ReturnType<typeof vi.fn>).mock.calls
        .map(([target]) => String(target).replace(/\\/g, '/'));
      expect(traversedDirs.some((target) => target.endsWith(nodepath.join(ALLOWED_DIR, 'node_modules').replace(/\\/g, '/')))).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('returns empty entries for an empty directory', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isDirectory: () => true } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readdirSync).mockReturnValue([] as unknown as ReturnType<typeof nodefs.readdirSync>);

      const result = await tool.execute(makeRequest('fs_list', { path: ALLOWED_DIR }));

      expect(result.entries).toHaveLength(0);
    });
  });

  describe('negative scenarios', () => {
    it('throws ACCESS_DENIED for path outside allowed roots', async () => {
      (allowedPaths.isAllowed as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      await expect(
        tool.execute(makeRequest('fs_list', { path: '/secret/dir' })),
      ).rejects.toThrow('ACCESS_DENIED');
    });

    it('throws NOT_FOUND when path does not exist', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(false);

      await expect(
        tool.execute(makeRequest('fs_list', { path: `${ALLOWED_DIR}/nope` })),
      ).rejects.toThrow('NOT_FOUND');
    });

    it('throws NOT_A_DIRECTORY when path is a file', async () => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isDirectory: () => false } as ReturnType<typeof nodefs.statSync>);

      await expect(
        tool.execute(makeRequest('fs_list', { path: `${ALLOWED_DIR}/file.ts` })),
      ).rejects.toThrow('NOT_A_DIRECTORY');
    });

    it.each([
      { label: 'recursive is string false', recursive: 'false' },
      { label: 'recursive is string true', recursive: 'true' },
      { label: 'recursive is numeric one', recursive: 1 },
      { label: 'recursive is numeric zero', recursive: 0 },
    ])('rejects non-boolean recursive flag when $label (REGRESSION)', async ({ recursive }) => {
      vi.mocked(nodefs.existsSync).mockReturnValue(true);
      vi.mocked(nodefs.statSync).mockReturnValue({ isDirectory: () => true } as ReturnType<typeof nodefs.statSync>);
      vi.mocked(nodefs.readdirSync).mockReturnValue([] as unknown as ReturnType<typeof nodefs.readdirSync>);

      await expect(
        tool.execute(makeRequest('fs_list', { path: ALLOWED_DIR, recursive })),
      ).rejects.toThrow('INVALID_RECURSIVE');
    });
  });
});

// ── FsWriteTool ───────────────────────────────────────────────────────────────

describe('FsWriteTool', () => {
  let tool: FsWriteTool;
  let allowedPaths: Partial<AllowedPathsService>;
  let reflector: Reflector;

  beforeEach(() => {
    vi.clearAllMocks();
    allowedPaths = {
      isAllowed: vi.fn().mockResolvedValue(true),
    };
    tool = new FsWriteTool(allowedPaths as AllowedPathsService, projectVfs);
    reflector = new Reflector();
  });

  describe('@Tool() decorator (REGRESSION)', () => {
    it('MUST have requiresConfirmation=true for filesystem write', () => {
      const metadata = reflector.get(TOOL_METADATA, FsWriteTool);
      expect(metadata.requiresConfirmation).toBe(true);
    });

    it('has correct tool name', () => {
      const metadata = reflector.get(TOOL_METADATA, FsWriteTool);
      expect(metadata.name).toBe('fs_write');
    });

    it('tells agents to use it for real project files', () => {
      const metadata = reflector.get(TOOL_METADATA, FsWriteTool);
      expect(metadata.description).toContain('real project files');
    });
  });

  describe('positive scenarios', () => {
    it('writes file and returns path and bytesWritten', async () => {
      vi.mocked(nodefs.mkdirSync).mockReturnValue(undefined);
      vi.mocked(nodefs.writeFileSync).mockReturnValue(undefined);

      const result = await tool.execute(
        makeRequest('fs_write', { path: `${ALLOWED_DIR}/out.txt`, content: 'Hello' }),
      );

      expect(result.bytesWritten).toBe(5);
      expect(result.path).toBeTruthy();
      expect(nodefs.writeFileSync).toHaveBeenCalled();
    });

    it('auto-creates parent directory via mkdirSync recursive', async () => {
      vi.mocked(nodefs.mkdirSync).mockReturnValue(undefined);
      vi.mocked(nodefs.writeFileSync).mockReturnValue(undefined);

      await tool.execute(
        makeRequest('fs_write', { path: `${ALLOWED_DIR}/deep/new/dir/file.txt`, content: 'x' }),
      );

      expect(nodefs.mkdirSync).toHaveBeenCalledWith(expect.any(String), { recursive: true });
    });

    it('returns correct bytesWritten for multi-byte content', async () => {
      vi.mocked(nodefs.mkdirSync).mockReturnValue(undefined);
      vi.mocked(nodefs.writeFileSync).mockReturnValue(undefined);

      const content = 'abc';
      const result = await tool.execute(
        makeRequest('fs_write', { path: `${ALLOWED_DIR}/out.txt`, content }),
      );

      expect(result.bytesWritten).toBe(Buffer.byteLength(content, 'utf8'));
    });

    it('allows valid JSON writes', async () => {
      vi.mocked(nodefs.mkdirSync).mockReturnValue(undefined);
      vi.mocked(nodefs.writeFileSync).mockReturnValue(undefined);

      await tool.execute(
        makeRequest('fs_write', { path: `${ALLOWED_DIR}/metadata.json`, content: '{"name":"Magic Matter"}' }),
      );

      expect(nodefs.writeFileSync).toHaveBeenCalled();
    });
  });

  describe('negative scenarios', () => {
    it('throws ACCESS_DENIED for path outside allowed roots', async () => {
      (allowedPaths.isAllowed as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      await expect(
        tool.execute(makeRequest('fs_write', { path: '/etc/evil.txt', content: 'pwned' })),
      ).rejects.toThrow('ACCESS_DENIED');
    });

    it('checks missing write targets using the real path of the deepest existing parent', async () => {
      (allowedPaths.isAllowed as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      await expect(
        tool.execute(makeRequest('fs_write', { path: `${ALLOWED_DIR}/link/new.txt`, content: 'x' })),
      ).rejects.toThrow('ACCESS_DENIED');

      expect(allowedPaths.isAllowed).toHaveBeenCalledWith(expect.any(String), { allowMissingPath: true });
      expect(nodefs.writeFileSync).not.toHaveBeenCalled();
    });

    it('does not call writeFileSync when access is denied', async () => {
      (allowedPaths.isAllowed as ReturnType<typeof vi.fn>).mockResolvedValue(false);

      try {
        await tool.execute(makeRequest('fs_write', { path: '/etc/evil.txt', content: 'x' }));
      } catch {
        // expected
      }

      expect(nodefs.writeFileSync).not.toHaveBeenCalled();
    });

    it.each([
      { label: 'path is empty', path: '' },
      { label: 'path is whitespace', path: '   ' },
    ])('rejects blank target path when $label (REGRESSION)', async ({ path }) => {
      vi.mocked(nodefs.mkdirSync).mockReturnValue(undefined);
      vi.mocked(nodefs.writeFileSync).mockReturnValue(undefined);

      await expect(
        tool.execute(makeRequest('fs_write', { path, content: 'hello' })),
      ).rejects.toThrow('INVALID_PATH');

      expect(nodefs.writeFileSync).not.toHaveBeenCalled();
    });

    it.each([
      { label: 'content is undefined', content: undefined },
      { label: 'content is null', content: null },
      { label: 'content is an object', content: { hello: 'world' } },
      { label: 'content is numeric', content: 123 },
    ])('rejects non-string content when $label (REGRESSION)', async ({ content }) => {
      vi.mocked(nodefs.mkdirSync).mockReturnValue(undefined);
      vi.mocked(nodefs.writeFileSync).mockReturnValue(undefined);

      await expect(
        tool.execute(makeRequest('fs_write', { path: `${ALLOWED_DIR}/out.txt`, content })),
      ).rejects.toThrow('INVALID_CONTENT');

      expect(nodefs.writeFileSync).not.toHaveBeenCalled();
    });

    it('rejects malformed JSON writes before touching disk', async () => {
      vi.mocked(nodefs.mkdirSync).mockReturnValue(undefined);
      vi.mocked(nodefs.writeFileSync).mockReturnValue(undefined);

      await expect(
        tool.execute(makeRequest('fs_write', { path: `${ALLOWED_DIR}/metadata.json`, content: '{"name":"Magic Matter"}\n}' })),
      ).rejects.toThrow('INVALID_JSON');

      expect(nodefs.mkdirSync).not.toHaveBeenCalled();
      expect(nodefs.writeFileSync).not.toHaveBeenCalled();
    });
  });
});
