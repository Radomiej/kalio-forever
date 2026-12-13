/**
 * VFS-owned port for private app-data directories that live next to the Kalio database
 * (runtime config dirs, never workspace content). Implemented by VFSModule so filesystem
 * access stays inside it; consumers only ever receive the absolute path.
 */
export const APP_DATA_DIRECTORY = Symbol('APP_DATA_DIRECTORY');

export interface AppDataDirectoryPort {
  /**
   * Absolute path of `<database dir>/<name>`, created if missing.
   * `name` must be a single safe path segment (letters, digits, `.`, `_`, `-`; not `.` or `..`).
   */
  ensure(name: string): Promise<string>;
}
