import { describe, expect, it } from 'vitest';
import {
  buildArchitectureCliAgentContext,
  buildArchitectureVfsEvidenceContext,
} from './architecture-runtime-context.utils';
import type { ArchitectureVfsHydrationResult } from './architecture-vfs-hydration';

describe('architecture runtime context utils', () => {
  it('builds CLI agent context from enabled configs without overwriting existing explicit context', () => {
    expect(buildArchitectureCliAgentContext(
      { availableCliAgents: ['manual'] },
      [{ agentId: 'codex', enabled: true, model: ' gpt-5 ', architecturePreference: ' implementation ' }],
    )).toEqual({ availableCliAgents: ['manual'] });

    expect(buildArchitectureCliAgentContext(
      { projectPath: 'C:/repo' },
      [
        { agentId: 'codex', enabled: true, model: ' gpt-5 ', architecturePreference: ' implementation ' },
        { agentId: 'gemini', enabled: false, model: 'ignored', architecturePreference: 'ignored' },
        { agentId: 'claude', enabled: true, model: '', architecturePreference: ' review ' },
      ],
    )).toEqual({
      projectPath: 'C:/repo',
      availableCliAgents: ['codex', 'claude'],
      architectureCliAgentsEnabled: true,
      cliAgentToolPreferences: {
        codex: { model: 'gpt-5', preference: 'implementation' },
        claude: { preference: 'review' },
      },
    });
  });

  it('builds bounded VFS evidence excerpts from copied files', () => {
    const hydration: ArchitectureVfsHydrationResult = {
      fromSessionId: 'source-session',
      targetPrefix: '',
      requestedPaths: [],
      copiedFiles: [
        { fromPath: 'a.md', toPath: 'a.md', sizeBytes: 4 },
        { fromPath: 'b.md', toPath: 'b.md', sizeBytes: 2000 },
      ],
      skippedPaths: [],
    };
    const files = new Map([
      ['a.md', Buffer.from('abcd')],
      ['b.md', Buffer.from('x'.repeat(2000))],
    ]);

    expect(buildArchitectureVfsEvidenceContext(
      { projectPath: 'C:/repo' },
      {
        rootSessionId: 'root-session',
        hydration,
        readFile: (path) => files.get(path) ?? Buffer.alloc(0),
        maxExcerptBytes: 5,
        maxTotalBytes: 8,
      },
    )).toEqual({
      projectPath: 'C:/repo',
      architectureVfsEvidence: {
        rootSessionId: 'root-session',
        sourceSessionId: 'source-session',
        totalCopiedFiles: 2,
        files: [
          { path: 'a.md', sizeBytes: 4, excerpt: 'abcd', truncated: false },
          { path: 'b.md', sizeBytes: 2000, excerpt: 'xxxx', truncated: true },
        ],
      },
    });
  });

  it('omits text excerpts for binary files and keeps their budget for text files', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const nulBinary = Buffer.from('abc\u0000def');
    const hydration: ArchitectureVfsHydrationResult = {
      fromSessionId: 'source-session',
      targetPrefix: 'refs',
      requestedPaths: [],
      copiedFiles: [
        { fromPath: 'img.png', toPath: 'refs/img.png', sizeBytes: png.length },
        { fromPath: 'blob.dat', toPath: 'refs/blob.dat', sizeBytes: nulBinary.length },
        { fromPath: 'notes.md', toPath: 'refs/notes.md', sizeBytes: 6 },
      ],
      skippedPaths: [],
    };
    const files = new Map([
      ['refs/img.png', png],
      ['refs/blob.dat', nulBinary],
      ['refs/notes.md', Buffer.from('zażółć')],
    ]);

    const result = buildArchitectureVfsEvidenceContext(undefined, {
      rootSessionId: 'root-session',
      hydration,
      readFile: (path) => files.get(path) ?? Buffer.alloc(0),
      maxExcerptBytes: 5,
      maxTotalBytes: 5,
    });

    expect(result?.['architectureVfsEvidence']).toEqual({
      rootSessionId: 'root-session',
      sourceSessionId: 'source-session',
      totalCopiedFiles: 3,
      files: [
        { path: 'refs/img.png', sizeBytes: png.length, binary: true },
        { path: 'refs/blob.dat', sizeBytes: nulBinary.length, binary: true },
        // Cut mid-character at byte 5: still text, decoded without throwing.
        { path: 'refs/notes.md', sizeBytes: 6, excerpt: 'zaż\uFFFD', truncated: true },
      ],
    });
  });
});
