import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDataDirectoryService } from './app-data-directory.service';

describe('AppDataDirectoryService', () => {
  let dir: string | undefined;
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  const service = async () => {
    dir = await mkdtemp(join(tmpdir(), 'kalio-appdata-'));
    const config = { get: (_key: string, fallback: string) => (_key === 'DATABASE_PATH' ? join(dir!, 'kalio.db') : fallback) };
    return new AppDataDirectoryService(config as never);
  };

  it('creates <database dir>/<name> and returns its absolute path', async () => {
    const path = await (await service()).ensure('claude-config');
    expect(path).toBe(join(dir!, 'claude-config'));
    expect((await stat(path)).isDirectory()).toBe(true);
  });

  it('is idempotent', async () => {
    const appData = await service();
    await appData.ensure('claude-config');
    await expect(appData.ensure('claude-config')).resolves.toBe(join(dir!, 'claude-config'));
  });

  it.each(['', '.', '..', '../escape', 'a/b', 'a\\b', 'name with space'])('rejects unsafe name %j', async (name) => {
    await expect((await service()).ensure(name)).rejects.toThrow('Invalid app-data directory name');
  });
});
