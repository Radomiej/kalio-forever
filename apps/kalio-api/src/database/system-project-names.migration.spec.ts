import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { resolve } from 'node:path';

describe('system project names migration', () => {
  it('names the seeded system projects in English', () => {
    const sqlite = new Database(':memory:');
    try {
      migrate(drizzle(sqlite), { migrationsFolder: resolve(__dirname, 'migrations') });
      const rows = sqlite.prepare('SELECT id, name FROM projects WHERE is_system = 1 ORDER BY id').all();
      expect(rows).toEqual([
        { id: 'system:audit', name: 'Audit' },
        { id: 'system:external', name: 'External' },
        { id: 'system:none', name: 'No project' },
        { id: 'system:other', name: 'Other' },
      ]);
    } finally {
      sqlite.close();
    }
  });
});
