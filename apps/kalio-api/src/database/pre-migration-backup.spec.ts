import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleService } from './drizzle.service';
import { backUpBeforeMigration, removeOldBackups } from './pre-migration-backup';

const migrationsFolder = resolve(__dirname, 'migrations');
const total = (JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] }).entries.length;

describe('backup before a migration', () => {
  let folder: string;
  let dbPath: string;
  let backups: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'kalio-backup-'));
    dbPath = join(folder, 'kalio.db');
    backups = join(folder, 'backups');
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const query = (path: string, sql: string): unknown => {
    const db = new Database(path);
    try { return db.prepare(sql).pluck().get(); } finally { db.close(); }
  };
  const change = (path: string, sql: string): void => {
    const db = new Database(path);
    try { db.exec(sql); } finally { db.close(); }
  };
  /** A database as an older version of Kalio leaves it, with one setting as user data. */
  const olderDatabase = (applied: number): void => {
    const fixture = join(folder, 'migrations');
    cpSync(migrationsFolder, fixture, { recursive: true });
    const journal = JSON.parse(readFileSync(join(fixture, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] };
    writeFileSync(join(fixture, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, applied) }));
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    migrate(drizzle(db), { migrationsFolder: fixture });
    db.exec("INSERT INTO app_settings (key, value, updated_at) VALUES ('mine', 'before', 1)");
    db.close();
  };
  const start = async (path = dbPath): Promise<void> => {
    const service = new DrizzleService({ get: (key: string, fallback?: string) => (key === 'DATABASE_PATH' ? path : fallback) } as never);
    await service.onModuleInit();
    service.onModuleDestroy();
  };

  it('copies the old database with its data, once', async () => {
    olderDatabase(total - 2);
    await start();
    const copy = join(backups, `kalio-schema-${total - 2}.db`);
    expect(readdirSync(backups)).toEqual([`kalio-schema-${total - 2}.db`]);
    expect(query(copy, "SELECT value FROM app_settings WHERE key = 'mine'")).toBe('before');
    expect(query(copy, 'SELECT count(*) FROM __drizzle_migrations')).toBe(total - 2);
    expect(query(dbPath, 'SELECT count(*) FROM __drizzle_migrations')).toBe(total);

    const bytes = readFileSync(copy);
    await start();
    expect(readFileSync(copy)).toEqual(bytes);
    expect(readdirSync(backups)).toHaveLength(1);
  });

  it('makes no copy of a new database or one in memory', async () => {
    await start();
    await start(':memory:');
    expect(existsSync(backups)).toBe(false);
  });

  it('keeps the good copy when several migrations fail at every start, and leaves the data as it was', async () => {
    olderDatabase(total - 2);
    const last = readdirSync(migrationsFolder).filter((name) => name.endsWith('.sql')).sort().at(-1)!;
    const table = /CREATE TABLE [`"]?(\w+)|ALTER TABLE [`"]?(\w+)|UPDATE [`"]?(\w+)/i.exec(readFileSync(join(migrationsFolder, last), 'utf8'))?.slice(1).find(Boolean);
    expect(table, last).toBeTruthy();
    change(dbPath, `ALTER TABLE ${table} RENAME TO hidden_table`);

    for (let attempt = 0; attempt < 4; attempt += 1) await expect(start()).rejects.toThrow('Database migration failed');

    expect(readdirSync(backups)).toEqual([`kalio-schema-${total - 2}.db`]);
    expect(query(dbPath, 'SELECT count(*) FROM __drizzle_migrations')).toBe(total - 2);
    expect(query(join(backups, `kalio-schema-${total - 2}.db`), "SELECT value FROM app_settings WHERE key = 'mine'")).toBe('before');
  });

  it('replaces a half-written copy from an interrupted start', async () => {
    olderDatabase(total - 1);
    mkdirSync(backups);
    writeFileSync(join(backups, `kalio-schema-${total - 1}.db.tmp`), 'half');
    await start();
    expect(readdirSync(backups)).toEqual([`kalio-schema-${total - 1}.db`]);
  });

  it('stops the start and changes nothing when the copy is impossible', async () => {
    olderDatabase(total - 1);
    writeFileSync(backups, 'a file where the folder should be');
    await expect(start()).rejects.toThrow(/could not copy the database.*changed nothing.*MB is free/s);
    expect(query(dbPath, 'SELECT count(*) FROM __drizzle_migrations')).toBe(total - 1);
  });

  it('copies a database with tables but without a migration journal', () => {
    change(dbPath, 'CREATE TABLE old (x); INSERT INTO old VALUES (7)');
    const db = new Database(dbPath);
    const copy = backUpBeforeMigration(db as never, dbPath, { applied: 0, pending: true });
    db.close();
    expect(copy).toBe(join(backups, 'kalio-schema-0.db'));
    expect(query(copy!, 'SELECT x FROM old')).toBe(7);
  });

  it('keeps the newest three automatic copies and no other file is touched', () => {
    mkdirSync(join(backups, 'kalio', '2026'), { recursive: true });
    for (const [index, version] of [39, 40, 9, 41].entries()) {
      const file = join(backups, `kalio-schema-${version}.db`);
      writeFileSync(file, '');
      utimesSync(file, index + 1, index + 1);
    }
    for (const name of ['kalio-schema-mine.db', 'kalio-qa-schema-1.db', 'notes.txt']) writeFileSync(join(backups, name), '');
    removeOldBackups(dbPath);
    expect(readdirSync(backups).sort()).toEqual(['kalio', 'kalio-qa-schema-1.db', 'kalio-schema-40.db', 'kalio-schema-41.db', 'kalio-schema-9.db', 'kalio-schema-mine.db', 'notes.txt']);
  });

  const bun = process.env.KALIO_BUN_BINARY || 'bun';
  it.skipIf(spawnSync(bun, ['--version'], { windowsHide: true }).status !== 0)('works with the Bun driver', () => {
    for (const name of ['sqlite-runtime.ts', 'pre-migration-backup.ts']) cpSync(join(__dirname, name), join(folder, name));
    writeFileSync(join(folder, 'run.ts'), `
      import { createSqliteDatabase } from './sqlite-runtime';
      import { backUpBeforeMigration } from './pre-migration-backup';
      const { client } = createSqliteDatabase(${JSON.stringify(dbPath)});
      client.exec('PRAGMA journal_mode = WAL; CREATE TABLE old (x); INSERT INTO old VALUES (7);');
      console.log(backUpBeforeMigration(client, ${JSON.stringify(dbPath)}, { applied: 5, pending: true }));`);
    const run = spawnSync(bun, [join(folder, 'run.ts')], { encoding: 'utf8', windowsHide: true });
    expect(run.stdout.trim(), run.stderr).toBe(join(backups, 'kalio-schema-5.db'));
    expect(query(join(backups, 'kalio-schema-5.db'), 'SELECT x FROM old')).toBe(7);
  });
});
