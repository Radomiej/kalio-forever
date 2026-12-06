import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';

/** Opt-in Windows read mode; see docs/spec/codex-native-boundary.md "Windows deny-list mode". */
export const CODEX_WINDOWS_READ_MODE_ENV = 'KALIO_CODEX_WINDOWS_READ_MODE';
export const CODEX_WINDOWS_EXTRA_DENY_ENV = 'KALIO_CODEX_WINDOWS_DENY';

type FilesystemAccess = 'read' | 'deny';

export interface CodexNativeBoundaryHost {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  homeDir: string;
  exists: (target: string) => boolean;
  listDir: (target: string) => string[];
  windowsReadModeEnabled?: () => boolean;
}

let readWindowsReadMode = () => false;

/** Module-owned cache: call sites remain synchronous and do not depend on Nest. */
export function registerCodexWindowsReadMode(getter: () => boolean): () => void {
  readWindowsReadMode = getter;
  return () => { if (readWindowsReadMode === getter) readWindowsReadMode = () => false; };
}

const defaultHost = (): CodexNativeBoundaryHost => ({
  platform: process.platform,
  env: process.env,
  homeDir: homedir(),
  exists: existsSync,
  listDir: (target) => readdirSync(target),
  windowsReadModeEnabled: readWindowsReadMode,
});

/** Credential files and folders under the user's home that a Windows deny-list profile hides from native Codex commands. */
const HOME_SECRETS = [
  '.codex/auth.json',
  '.claude/.credentials.json',
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.docker/config.json',
  '.git-credentials',
  '.npmrc',
  '.config/gh',
  'AppData/Roaming/gh',
];

/** Named profiles are supported by Codex 0.167; its legacy sandbox shape cannot restrict reads. */
export function createCodexNativeBoundary(cwd?: string, host: CodexNativeBoundaryHost = defaultHost()) {
  // A fresh id avoids merging a same-named profile's extra roots from user/project config.
  const permissions = `kalio_native_${nanoid().replace(/-/g, '_')}`;
  const windowsDenyList = host.platform === 'win32'
    && (host.env[CODEX_WINDOWS_READ_MODE_ENV] === 'deny-list' || host.windowsReadModeEnabled?.() === true);
  const filesystem: Record<string, FilesystemAccess> = windowsDenyList
    ? { ':root': 'read', ...(cwd ? { [cwd]: 'read' } : {}), ...windowsDenies(cwd, host) }
    : { ':root': 'deny', ':minimal': 'read', ...(cwd ? { [cwd]: 'read' } : {}) };
  return {
    permissions,
    config: {
      'memories.use_memories': false,
      'memories.generate_memories': false,
      // Only the elevated Windows sandbox applies per-path deny ACLs; the unelevated one refuses split read rules.
      ...(windowsDenyList ? { 'windows.sandbox': 'elevated' } : {}),
      [`permissions.${permissions}`]: {
        filesystem,
        network: { enabled: false },
      },
    },
    approvalPolicy: 'untrusted' as const,
    approvalsReviewer: 'user' as const,
  };
}

/**
 * Deny entries for the Windows deny-list mode: known credential paths, the Kalio data directory (database, keys, backups)
 * and operator-supplied extras. Paths that do not exist are skipped (Codex fails to apply ACLs to them), and a path that is
 * the project or one of its ancestors is never denied, so the approved project stays readable.
 */
export function windowsDenies(cwd: string | undefined, host: CodexNativeBoundaryHost): Record<string, FilesystemAccess> {
  const candidates = HOME_SECRETS.map((entry) => path.win32.join(host.homeDir, entry));
  const databasePath = host.env['DATABASE_PATH'];
  if (databasePath) candidates.push(...dataDirEntries(path.win32.dirname(path.win32.resolve(databasePath)), cwd, host));
  for (const extra of (host.env[CODEX_WINDOWS_EXTRA_DENY_ENV] ?? '').split(';')) {
    if (extra.trim()) candidates.push(path.win32.resolve(extra.trim()));
  }
  const denies: Record<string, FilesystemAccess> = {};
  for (const candidate of candidates) {
    if (!host.exists(candidate) || (cwd && containsOrEquals(candidate, cwd))) continue;
    denies[candidate] = 'deny';
  }
  return denies;
}

/** The data directory itself, or, when the project lives inside it (Kalio workspaces), its other top-level entries. */
function dataDirEntries(dataDir: string, cwd: string | undefined, host: CodexNativeBoundaryHost): string[] {
  if (!cwd || !containsOrEquals(dataDir, cwd)) return [dataDir];
  if (!host.exists(dataDir)) return [];
  return host.listDir(dataDir).map((name) => path.win32.join(dataDir, name));
}

function containsOrEquals(parent: string, child: string): boolean {
  const relative = path.win32.relative(path.win32.resolve(parent).toLowerCase(), path.win32.resolve(child).toLowerCase());
  return relative === '' || (!relative.startsWith('..') && !path.win32.isAbsolute(relative));
}

export type CodexNativeBoundary = ReturnType<typeof createCodexNativeBoundary>;

export function verifyCodexNativeBoundary(response: unknown, permissions: string): void {
  if (!response || typeof response !== 'object' || !('activePermissionProfile' in response)) {
    throw boundaryError();
  }
  const active = response.activePermissionProfile;
  if (!active || typeof active !== 'object' || !('id' in active) || active.id !== permissions) {
    throw boundaryError();
  }
}

function boundaryError(): Error {
  return new Error('CODEX_NATIVE_BOUNDARY_UNVERIFIED: Codex did not confirm the restricted project permission profile. Update Codex and configure a sandbox that enforces restricted reads; Kalio will not fall back to unrestricted native access.');
}
