import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

export interface RuntimeDataDirectoryOptions {
  /** Environment variable that sets the folder explicitly. */
  envKey: string;
  /** Folder name below the data root. */
  name: string;
  /** Subfolder that holds the user's own files. */
  userFolder: string;
}

export const RA_APPS_DIRECTORY: RuntimeDataDirectoryOptions = { envKey: 'RA_APPS_PATH', name: 'ra-apps', userFolder: 'user' };

const ADOPTED_MARKER = '.adopted-program-files';
const logger = new Logger('RuntimeDataDirectory');

/**
 * Folder for user files that outlive an update. Installed runtimes and the desktop app pass KALIO_DATA_ROOT;
 * without it (development) the folder stays below the working directory.
 */
export function openRuntimeDataDirectory(
  config: Pick<ConfigService, 'get'> | undefined,
  options: RuntimeDataDirectoryOptions,
  cwd = process.cwd(),
): string {
  const configured = config?.get<string>(options.envKey);
  if (configured) return resolve(configured);
  const dataRoot = config?.get<string>('KALIO_DATA_ROOT');
  if (!dataRoot) return resolve(cwd, 'data', options.name);

  const directory = resolve(dataRoot, options.name);
  adoptProgramFolderFiles(directory, options, cwd);
  return directory;
}

// TODO: legacy fallback: up to 1.5.0 these files were written next to the program, in a new folder per version,
// so every update left them behind. They are copied once; the old folders stay untouched. The marker is written
// only after everything was copied, so a failed copy is tried again on the next start.
function adoptProgramFolderFiles(directory: string, options: RuntimeDataDirectoryOptions, cwd: string): void {
  const marker = join(directory, ADOPTED_MARKER);
  if (existsSync(marker)) return;
  const userDirectory = join(directory, options.userFolder);
  const unfinished = join(directory, '.adopting');
  try {
    mkdirSync(userDirectory, { recursive: true });
    const kept = new Set(readdirSync(userDirectory).map(withoutZip));
    for (const programFolder of programFoldersNewestFirst(cwd)) {
      const source = join(programFolder, 'data', options.name, options.userFolder);
      if (!existsSync(source)) continue;
      const entries = readdirSync(source).filter((entry) => !entry.startsWith('.') && !kept.has(withoutZip(entry)));
      for (const entry of entries) {
        rmSync(unfinished, { recursive: true, force: true });
        cpSync(join(source, entry), unfinished, { recursive: true });
        renameSync(unfinished, join(userDirectory, entry));
        logger.log(`Copied to the data folder: ${join(source, entry)}`);
      }
      entries.forEach((entry) => kept.add(withoutZip(entry)));
    }
    writeFileSync(marker, '');
  } catch (error) {
    logger.error(`Could not bring all user files into ${directory}; the next start tries again`, error);
  }
}

/** An RA-App is stored as `<id>.zip` right after its upload and as the folder `<id>` later. */
function withoutZip(entry: string): string {
  return entry.replace(/\.zip$/, '');
}

function programFoldersNewestFirst(cwd: string): string[] {
  const versionsRoot = dirname(dirname(cwd));
  if (basename(cwd) !== 'server' || basename(versionsRoot) !== 'versions') return [cwd];
  return readdirSync(versionsRoot)
    .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
    .map((version) => join(versionsRoot, version, 'server'));
}
