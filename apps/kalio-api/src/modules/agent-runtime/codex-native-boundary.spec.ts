import { describe, expect, it } from 'vitest';
import { createCodexNativeBoundary, type CodexNativeBoundaryHost } from './codex-native-boundary';

const home = 'C:\\Users\\dev';
function host(overrides: Partial<CodexNativeBoundaryHost> = {}, existing: string[] = []): CodexNativeBoundaryHost {
  const present = new Set(existing.map((entry) => entry.toLowerCase()));
  return {
    platform: 'win32',
    env: {},
    homeDir: home,
    exists: (target) => present.has(target.toLowerCase()),
    listDir: () => [],
    ...overrides,
  };
}
const filesystemOf = (boundary: ReturnType<typeof createCodexNativeBoundary>) =>
  ((boundary.config as Record<string, unknown>)[`permissions.${boundary.permissions}`] as { filesystem: Record<string, string> }).filesystem;

describe('createCodexNativeBoundary', () => {
  it('keeps the root-deny profile by default, also on Windows', () => {
    const boundary = createCodexNativeBoundary('C:\\Projects\\kalio', host({}, [`${home}\\.ssh`]));
    expect(filesystemOf(boundary)).toEqual({ ':root': 'deny', ':minimal': 'read', 'C:\\Projects\\kalio': 'read' });
    expect(boundary.config).not.toHaveProperty(['windows.sandbox']);
  });

  it('ignores the Windows deny-list flag on other platforms', () => {
    const boundary = createCodexNativeBoundary('/srv/kalio', host({ platform: 'linux', env: { KALIO_CODEX_WINDOWS_READ_MODE: 'deny-list' } }));
    expect(filesystemOf(boundary)[':root']).toBe('deny');
  });

  it('uses the operator setting on Windows while keeping network and approval policy restricted', () => {
    const boundary = createCodexNativeBoundary('E:\\work', host({ windowsReadModeEnabled: () => true }, [`${home}\\.ssh`]));
    expect(filesystemOf(boundary)).toEqual({ ':root': 'read', 'E:\\work': 'read', [`${home}\\.ssh`]: 'deny' });
    expect(boundary.config['windows.sandbox']).toBe('elevated');
    expect((boundary.config as Record<string, unknown>)[`permissions.${boundary.permissions}`]).toMatchObject({ network: { enabled: false } });
    expect(boundary.approvalPolicy).toBe('untrusted');
    expect(boundary.approvalsReviewer).toBe('user');
  });

  it.each(['linux', 'darwin'] as const)('ignores the operator setting on %s', (platform) => {
    const boundary = createCodexNativeBoundary('/srv/project', host({ platform, windowsReadModeEnabled: () => true }));
    expect(filesystemOf(boundary)[':root']).toBe('deny');
    expect(boundary.config).not.toHaveProperty(['windows.sandbox']);
  });

  it('keeps the env override effective when the operator setting is off', () => {
    const boundary = createCodexNativeBoundary(undefined, host({
      windowsReadModeEnabled: () => false, env: { KALIO_CODEX_WINDOWS_READ_MODE: 'deny-list' },
    }));
    expect(filesystemOf(boundary)[':root']).toBe('read');
  });

  it('opt-in Windows mode reads the disk but denies existing secrets, the data dir and extras', () => {
    const boundary = createCodexNativeBoundary('E:\\work\\project', host(
      { env: { KALIO_CODEX_WINDOWS_READ_MODE: 'deny-list', DATABASE_PATH: 'D:\\kalio-data\\kalio.db', KALIO_CODEX_WINDOWS_DENY: 'D:\\vault; D:\\missing' } },
      [`${home}\\.codex\\auth.json`, `${home}\\.ssh`, 'D:\\kalio-data', 'D:\\vault'],
    ));
    expect(filesystemOf(boundary)).toEqual({
      ':root': 'read',
      'E:\\work\\project': 'read',
      [`${home}\\.codex\\auth.json`]: 'deny',
      [`${home}\\.ssh`]: 'deny',
      'D:\\kalio-data': 'deny',
      'D:\\vault': 'deny',
    });
    expect(boundary.config['windows.sandbox']).toBe('elevated');
    expect((boundary.config as Record<string, unknown>)[`permissions.${boundary.permissions}`]).toMatchObject({ network: { enabled: false } });
  });

  it('never denies the project or its ancestors; a project inside the data dir denies its siblings instead', () => {
    const boundary = createCodexNativeBoundary('D:\\kalio-data\\workspaces\\p1', host(
      {
        env: { KALIO_CODEX_WINDOWS_READ_MODE: 'deny-list', DATABASE_PATH: 'D:\\kalio-data\\kalio.db', KALIO_CODEX_WINDOWS_DENY: 'D:\\kalio-data\\workspaces' },
        listDir: () => ['kalio.db', 'workspaces', 'keys'],
      },
      ['D:\\kalio-data', 'D:\\kalio-data\\kalio.db', 'D:\\kalio-data\\workspaces', 'D:\\kalio-data\\keys'],
    ));
    const filesystem = filesystemOf(boundary);
    expect(filesystem['D:\\kalio-data\\kalio.db']).toBe('deny');
    expect(filesystem['D:\\kalio-data\\keys']).toBe('deny');
    expect(filesystem).not.toHaveProperty('D:\\kalio-data');
    expect(filesystem).not.toHaveProperty('D:\\kalio-data\\workspaces');
    expect(filesystem['D:\\kalio-data\\workspaces\\p1']).toBe('read');
  });
});
