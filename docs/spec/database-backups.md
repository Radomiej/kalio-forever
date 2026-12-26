# Database copy before an update

Status: as built (2026-12-26). Code: `apps/kalio-api/src/database/pre-migration-backup.ts`, called from `DrizzleService.onModuleInit`.

A new version of Kalio may change the structure of the main database, and that cannot be undone. Before it does, Kalio copies the database.

| | |
|---|---|
| When | at start, if this version brings database migrations that the file does not have yet, before anything is changed |
| Where | `backups/` next to the database, for example `data/backups/kalio-schema-41.db`; the number is how many migrations the copied database had |
| How many | the newest three; older ones are removed only after a successful update |
| Not copied | a new database, one in memory, one that is already up to date |

- The copy is written under a temporary name, checked with `PRAGMA quick_check`, and only then renamed. There is one copy per number, so an update that fails at every start cannot push a good copy out.
- When the copy cannot be made, Kalio does not start and does not touch the database. The message names the folder and the space needed.
- When a migration fails, none of the pending ones stay: they run in one transaction. Kalio does not start and the database stays as it was.
- The copy holds the same private data as the database, saved provider keys included (stored exactly as in the original), and gets the same file permissions.
- **Not included:** memory files (`MEMORY_DB_PATH`), workspaces and the master key. The copy is no replacement for a full backup of the data folder.
- `scripts/reset-kalio-db.mjs` keeps its own copies in `backups/<name>/<time>/`; they are never removed automatically.

## Going back

1. Stop Kalio.
2. In the data folder, move `kalio.db`, `kalio.db-wal` and `kalio.db-shm` (if they exist) to another place. A leftover `-wal` file must not stay next to the restored database.
3. Copy `backups/kalio-schema-<number>.db` to `kalio.db`.
4. Start the older version of Kalio. The new version would update the restored file again.

Everything done in Kalio after the update is missing from the copy.
