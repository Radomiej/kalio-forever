import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as nodepath from 'node:path';
import type { ToolCallRequest } from '@kalio/types';
import type { AllowedPathsService } from '../../allowed-paths/allowed-paths.service';
import type { VFSService } from '../../vfs/vfs.service';
import { FsEditTool } from './fs-edit.tool';

const vfs = { resolveFilesystemPath: async (_sessionId: string, path: string) => ({ path: nodepath.resolve(path) }) } as VFSService;
const allowAll = { isAllowed: async () => true } as unknown as AllowedPathsService;
const denyAll = { isAllowed: async () => false } as unknown as AllowedPathsService;

const request = (args: Record<string, unknown>): ToolCallRequest => ({ callId: 'c1', sessionId: 's1', toolName: 'fs_edit', args });

describe('FsEditTool', () => {
  let dir: string;
  let file: string;
  const tool = new FsEditTool(allowAll, vfs);

  beforeEach(() => {
    dir = mkdtempSync(nodepath.join(tmpdir(), 'fs-edit-'));
    file = nodepath.join(dir, 'a.mjs');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('replaces a unique span and leaves every other byte unchanged', async () => {
    writeFileSync(file, 'const a = `&rarr;`;\nconst b = 1;\nconst c = 2;\n');
    const result = await tool.execute(request({ path: file, oldText: 'const b = 1;', newText: 'const b = 3;' }));
    expect(readFileSync(file, 'utf8')).toBe('const a = `&rarr;`;\nconst b = 3;\nconst c = 2;\n');
    expect(result.replacements).toBe(1);
    expect(result.sha256).toBe(createHash('sha256').update(readFileSync(file, 'utf8')).digest('hex'));
  });

  it('treats $ patterns in newText literally', async () => {
    writeFileSync(file, 'x = 1;\n');
    await tool.execute(request({ path: file, oldText: 'x = 1;', newText: "x = `${'$&'}`;" }));
    expect(readFileSync(file, 'utf8')).toBe("x = `${'$&'}`;\n");
  });

  it('refuses a missing span with NO_MATCH and writes nothing', async () => {
    writeFileSync(file, 'abc\n');
    await expect(tool.execute(request({ path: file, oldText: 'zzz', newText: 'y' }))).rejects.toThrow(/NO_MATCH/);
    expect(readFileSync(file, 'utf8')).toBe('abc\n');
  });

  it('refuses an ambiguous span unless replaceAll is set', async () => {
    writeFileSync(file, 'a; a; a;\n');
    await expect(tool.execute(request({ path: file, oldText: 'a;', newText: 'b;' }))).rejects.toThrow(/AMBIGUOUS_MATCH: oldText occurs 3 times/);
    const result = await tool.execute(request({ path: file, oldText: 'a;', newText: 'b;', replaceAll: true }));
    expect(result.replacements).toBe(3);
    expect(readFileSync(file, 'utf8')).toBe('b; b; b;\n');
  });

  it('keeps a CRLF file CRLF when the model sends LF text', async () => {
    writeFileSync(file, 'one\r\ntwo\r\nthree\r\n');
    await tool.execute(request({ path: file, oldText: 'one\ntwo', newText: 'one\nTWO\nextra' }));
    expect(readFileSync(file, 'utf8')).toBe('one\r\nTWO\r\nextra\r\nthree\r\n');
  });

  it('refuses a stale file when expectedSha256 does not match', async () => {
    writeFileSync(file, 'abc\n');
    await expect(tool.execute(request({ path: file, oldText: 'abc', newText: 'x', expectedSha256: 'deadbeef' }))).rejects.toThrow(/STALE_FILE/);
    expect(readFileSync(file, 'utf8')).toBe('abc\n');
  });

  it('refuses a path outside allowed roots', async () => {
    writeFileSync(file, 'abc\n');
    const denied = new FsEditTool(denyAll, vfs);
    await expect(denied.execute(request({ path: file, oldText: 'abc', newText: 'x' }))).rejects.toThrow(/ACCESS_DENIED/);
    expect(readFileSync(file, 'utf8')).toBe('abc\n');
  });

  it('refuses missing files, empty oldText and malformed JSON results', async () => {
    await expect(tool.execute(request({ path: nodepath.join(dir, 'nope.ts'), oldText: 'a', newText: 'b' }))).rejects.toThrow(/FILE_NOT_FOUND/);
    writeFileSync(file, 'abc\n');
    await expect(tool.execute(request({ path: file, oldText: '', newText: 'b' }))).rejects.toThrow(/INVALID_ARGS/);
    const json = nodepath.join(dir, 'a.json');
    writeFileSync(json, '{"a":1}');
    await expect(tool.execute(request({ path: json, oldText: '1}', newText: '1' }))).rejects.toThrow(/INVALID_JSON/);
    expect(readFileSync(json, 'utf8')).toBe('{"a":1}');
  });
});
