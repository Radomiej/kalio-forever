import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { createSqliteDatabase, type SqliteClient } from './sqlite-runtime';

const KEPT_BACKUPS = 3;

export interface MigrationState {
  /** How many migrations the database already has. */
  applied: number;
  /** Whether this version of Kalio brings newer ones. */
  pending: boolean;
}

function backupLocation(dbPath: string): { folder: string; prefix: string } {
  return { folder: join(dirname(dbPath), 'backups'), prefix: `${basename(dbPath, extname(dbPath))}-schema-` };
}

/**
 * Copies a database that is about to be migrated, because migrations cannot be undone (docs/spec/database-backups.md).
 * There is one copy per schema version, so repeated failed starts replace the same file and push nothing out.
 * Returns the path of the copy, or null when there is nothing to protect.
 */
export function backUpBeforeMigration(sqlite: SqliteClient, dbPath: string, state: MigrationState): string | null {
  if (!state.pending || !existsSync(dbPath)) return null; // A database in memory has no file.
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get()) return null;

  const { folder, prefix } = backupLocation(dbPath);
  const target = join(folder, `${prefix}${state.applied}.db`);
  const temporary = `${target}.tmp`;
  try {
    mkdirSync(folder, { recursive: true });
    rmSync(temporary, { force: true }); // Left by a start that was interrupted while copying.
    sqlite.prepare('VACUUM INTO ?').run(temporary);
    chmodSync(temporary, statSync(dbPath).mode);
    assertReadable(temporary);
    renameSync(temporary, target);
    return target;
  } catch (error) {
    if (existsSync(temporary)) rmSync(temporary);
    const megabytes = Math.ceil(statSync(dbPath).size / 1e6);
    throw new Error(
      `Kalio could not copy the database before updating it, so it changed nothing: ${error instanceof Error ? error.message : String(error)}. `
      + `Make sure that about ${megabytes} MB is free and that ${folder} is writable, then start Kalio again.`,
      { cause: error },
    );
  }
}

/** Call only after the migration succeeded. */
export function removeOldBackups(dbPath: string): void {
  const { folder, prefix } = backupLocation(dbPath);
  if (!existsSync(folder)) return;
  const copies = readdirSync(folder)
    .filter((name) => name.startsWith(prefix) && /^\d+\.db$/.test(name.slice(prefix.length)))
    .map((name) => ({ path: join(folder, name), at: statSync(join(folder, name)).mtimeMs }))
    .sort((left, right) => right.at - left.at);
  for (const { path } of copies.slice(KEPT_BACKUPS)) rmSync(path);
}

function assertReadable(path: string): void {
  const { client } = createSqliteDatabase(path, undefined, { readonly: true, fileMustExist: true });
  try {
    const result = client.prepare<{ quick_check: string }>('PRAGMA quick_check').get();
    if (result?.quick_check !== 'ok') throw new Error(`the copy is damaged (${result?.quick_check ?? 'no result'})`);
  } finally {
    client.close();
  }
}
