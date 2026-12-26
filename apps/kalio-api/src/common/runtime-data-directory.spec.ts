import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openRuntimeDataDirectory } from './runtime-data-directory';

const VARIANTS = { envKey: 'ARCHITECTURE_REGISTRY_PATH', name: 'architecture-registry', userFolder: 'schemas' };
const APPS = { envKey: 'RA_APPS_PATH', name: 'ra-apps', userFolder: 'user' };
const config = (env: Record<string, string>): ConfigService => ({ get: (key: string) => env[key] }) as unknown as ConfigService;

describe('openRuntimeDataDirectory', () => {
  let home: string;
  let dataRoot: string;
  const server = (version: string): string => join(home, 'app', 'versions', version, 'server');
  const write = (file: string, content: string): void => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const open = (options: typeof VARIANTS, env: Record<string, string> = { KALIO_DATA_ROOT: dataRoot }): string =>
    openRuntimeDataDirectory(config(env), options, server('1.10.0'));

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'kalio-data-'));
    dataRoot = join(home, 'data');
    mkdirSync(server('1.10.0'), { recursive: true });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('keeps a configured folder and the development default', () => {
    expect(open(VARIANTS, { KALIO_DATA_ROOT: dataRoot, ARCHITECTURE_REGISTRY_PATH: join(home, 'mine') })).toBe(join(home, 'mine'));
    expect(open(VARIANTS, {})).toBe(join(server('1.10.0'), 'data', 'architecture-registry'));
    expect(existsSync(dataRoot)).toBe(false);
  });

  it('brings files from every older version, the newest copy winning', () => {
    write(join(server('1.9.0'), 'data/architecture-registry/schemas/a.json'), 'newer');
    write(join(server('1.2.0'), 'data/architecture-registry/schemas/a.json'), 'older');
    write(join(server('1.2.0'), 'data/architecture-registry/schemas/b.json'), 'only in old');
    const directory = open(VARIANTS);
    expect(directory).toBe(join(dataRoot, 'architecture-registry'));
    expect(readFileSync(join(directory, 'schemas/a.json'), 'utf8')).toBe('newer');
    expect(readFileSync(join(directory, 'schemas/b.json'), 'utf8')).toBe('only in old');
    expect(existsSync(join(server('1.2.0'), 'data/architecture-registry/schemas/b.json'))).toBe(true);
  });

  it('copies whole app folders, without core apps or temporary files', () => {
    write(join(server('1.9.0'), 'data/ra-apps/user/todo/current.zip'), 'zip');
    write(join(server('1.9.0'), 'data/ra-apps/user/todo/history/1.0.0.zip'), 'old zip');
    write(join(server('1.9.0'), 'data/ra-apps/core/qa.zip'), 'core');
    write(join(server('1.9.0'), 'data/ra-apps/tmp/x'), 'tmp');
    const directory = open(APPS);
    expect(readFileSync(join(directory, 'user/todo/history/1.0.0.zip'), 'utf8')).toBe('old zip');
    expect(readdirSync(directory).filter((entry) => !entry.startsWith('.'))).toEqual(['user']);
    expect(readdirSync(dataRoot)).toEqual(['ra-apps']);
  });

  it('looks into old folders only once, so a deleted file stays deleted', () => {
    write(join(server('1.9.0'), 'data/architecture-registry/schemas/a.json'), 'a');
    const file = join(open(VARIANTS), 'schemas/a.json');
    rmSync(file);
    open(VARIANTS);
    expect(existsSync(file)).toBe(false);
  });

  it('tries again on the next start when a copy failed', () => {
    const source = join(server('1.9.0'), 'data/ra-apps/user');
    write(source, 'not a folder yet');
    const directory = open(APPS);
    mkdirSync(join(directory, 'user'), { recursive: true });
    rmSync(source);
    write(join(source, 'todo/current.zip'), 'zip');
    open(APPS);
    expect(readFileSync(join(directory, 'user/todo/current.zip'), 'utf8')).toBe('zip');
  });

  it('treats a single ZIP and an app folder of the same name as one app', () => {
    write(join(server('1.9.0'), 'data/ra-apps/user/todo/current.zip'), 'newer');
    write(join(server('1.2.0'), 'data/ra-apps/user/todo.zip'), 'older');
    write(join(server('1.2.0'), 'data/ra-apps/user/.raapp-upload-1.zip'), 'unfinished');
    expect(readdirSync(join(open(APPS), 'user'))).toEqual(['todo']);
  });

  it('brings the files of a desktop app from its own folder', () => {
    const desktop = join(home, 'resources', 'kalio-server');
    write(join(desktop, 'data/architecture-registry/schemas/a.json'), 'a');
    const directory = openRuntimeDataDirectory(config({ KALIO_DATA_ROOT: dataRoot }), VARIANTS, desktop);
    expect(readFileSync(join(directory, 'schemas/a.json'), 'utf8')).toBe('a');
  });
});
