import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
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
  if (!existsSync(directory)) adoptProgramFolderFiles(directory, options, cwd);
  return directory;
}

// TODO: legacy fallback: up to 1.5.0 these files were written next to the program, in a new folder per version,
// so every update left them behind. They are copied once; the old folders stay untouched.
function adoptProgramFolderFiles(directory: string, options: RuntimeDataDirectoryOptions, cwd: string): void {
  const staging = `${directory}.adopting`;
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(join(staging, options.userFolder), { recursive: true });
    for (const programFolder of programFoldersNewestFirst(cwd)) {
      const source = join(programFolder, 'data', options.name, options.userFolder);
      if (!existsSync(source)) continue;
      for (const entry of readdirSync(source)) {
        const target = join(staging, options.userFolder, entry);
        if (existsSync(target)) {
          logger.warn(`Kept the newest copy of ${entry}; an older one stays in ${source}`);
          continue;
        }
        cpSync(join(source, entry), target, { recursive: true });
        logger.log(`Copied to the data folder: ${join(source, entry)}`);
      }
    }
    renameSync(staging, directory);
  } catch (error) {
    logger.error(`Could not bring user files into ${directory}; they are still in the old program folder`, error);
  }
}

function programFoldersNewestFirst(cwd: string): string[] {
  const versionsRoot = dirname(dirname(cwd));
  if (basename(cwd) !== 'server' || basename(versionsRoot) !== 'versions') return [cwd];
  return readdirSync(versionsRoot)
    .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
    .map((version) => join(versionsRoot, version, 'server'));
}
