import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';

export interface UpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  /** True only for an installed runtime (KALIO_HOME + current.json) that the bundled updater can replace in place. */
  canAutoUpdate: boolean;
  updating: boolean;
  releaseUrl: string | null;
  notes: string | null;
  checkedAt: number | null;
  error: string | null;
  /** Why the last update did not finish; written by the updater, so it survives the restart. */
  lastUpdateError: UpdateFailure | null;
}

export interface UpdateFailure {
  at: number;
  message: string;
}

interface InstalledRuntime {
  home: string;
  versionRoot: string;
  runtimePath: string;
  updaterPath: string;
}

const CACHE_TTL_MS = 3_600_000;
const UPDATE_GIVE_UP_MS = 30 * 60_000;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEFAULT_REPOSITORY = 'Radomiej/kalio-forever';

export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (value: string): number[] | null => {
    const match = value.replace(/^v/, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    return match ? [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)] : null;
  };
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i]! > b[i]!;
  }
  return false;
}

@Injectable()
export class UpdatesService {
  private readonly logger = new Logger(UpdatesService.name);
  private cache: { at: number; latest: string; url: string; notes: string } | null = null;
  private lastError: string | null = null;
  private updateStartedAt: number | null = null;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async getStatus(force = false): Promise<UpdateStatus> {
    const currentVersion = this.currentVersion();
    const installed = await this.findInstalledRuntime().catch(() => null);
    if (this.env['KALIO_UPDATE_CHECK'] === 'off') {
      return this.build(currentVersion, installed, null, 'Update check is disabled (KALIO_UPDATE_CHECK=off).');
    }
    if (force || !this.cache || Date.now() - this.cache.at > CACHE_TTL_MS) {
      await this.refresh();
    }
    return this.build(currentVersion, installed, this.cache, this.cache ? null : this.lastError);
  }

  async apply(): Promise<{ started: true; targetVersion: string; startedAt: number }> {
    if (this.isUpdating(await this.readLastFailure())) throw new ConflictException('An update is already in progress.');
    const status = await this.getStatus(true);
    if (!status.updateAvailable || !status.latestVersion) throw new ConflictException('Kalio is already up to date.');
    const installed = await this.findInstalledRuntime().catch(() => null);
    if (!installed) {
      throw new ConflictException('Auto-update needs an installed Kalio runtime. Update this checkout manually or run `kalio update`.');
    }

    const startedAt = Date.now();
    this.updateStartedAt = startedAt;
    // The updater stops this server (--force: the user has confirmed it), installs beside the old version, restarts and
    // health-checks (rolls back on failure). It must not be our descendant when it stops us, hence --relaunch.
    const child = spawn(installed.runtimePath, [installed.updaterPath, '--relaunch', '--force'], {
      cwd: installed.versionRoot,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...this.env, KALIO_HOME: installed.home, KALIO_DATA_ROOT: join(installed.home, 'data') },
    });
    child.once('error', (error) => {
      this.updateStartedAt = null;
      this.logger.error(`Updater failed to start: ${error.message}`);
    });
    child.unref();
    this.logger.log(`Update to ${status.latestVersion} started; see ${join(installed.home, 'logs', 'updater.log')}`);
    return { started: true, targetVersion: status.latestVersion, startedAt };
  }

  private isUpdating(failure: UpdateFailure | null): boolean {
    const startedAt = this.updateStartedAt;
    return startedAt !== null && !(failure && failure.at >= startedAt) && Date.now() - startedAt < UPDATE_GIVE_UP_MS;
  }

  private async readLastFailure(): Promise<UpdateFailure | null> {
    const home = this.env['KALIO_HOME'];
    if (!home) return null;
    try {
      const saved = JSON.parse(await readFile(join(resolve(home), 'logs', 'last-update-error.json'), 'utf8')) as Partial<UpdateFailure>;
      return typeof saved.at === 'number' && typeof saved.message === 'string' ? { at: saved.at, message: saved.message } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.logger.warn(`Cannot read the last update error: ${String(error)}`);
      return null;
    }
  }

  private async build(
    currentVersion: string,
    installed: InstalledRuntime | null,
    release: { at: number; latest: string; url: string; notes: string } | null,
    error: string | null,
  ): Promise<UpdateStatus> {
    const lastUpdateError = await this.readLastFailure();
    return {
      currentVersion,
      latestVersion: release?.latest ?? null,
      updateAvailable: !!release && isNewerVersion(release.latest, currentVersion),
      canAutoUpdate: installed !== null,
      updating: this.isUpdating(lastUpdateError),
      lastUpdateError,
      releaseUrl: release?.url ?? null,
      notes: release?.notes ?? null,
      checkedAt: release?.at ?? null,
      error,
    };
  }

  private async refresh(): Promise<void> {
    const repository = this.env['KALIO_UPDATE_REPOSITORY'] ?? DEFAULT_REPOSITORY;
    if (!REPOSITORY_PATTERN.test(repository)) {
      this.lastError = 'KALIO_UPDATE_REPOSITORY must look like owner/name.';
      return;
    }
    try {
      const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
        headers: { 'User-Agent': 'Kalio-update-check', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
      const body = await response.json() as { tag_name?: unknown; html_url?: unknown; body?: unknown; draft?: unknown; prerelease?: unknown };
      if (body.draft || body.prerelease || typeof body.tag_name !== 'string') throw new Error('No stable release found');
      this.cache = {
        at: Date.now(),
        latest: body.tag_name.replace(/^v/, ''),
        url: typeof body.html_url === 'string' && body.html_url.startsWith('https://github.com/') ? body.html_url : `https://github.com/${repository}/releases`,
        notes: typeof body.body === 'string' ? body.body.slice(0, 600) : '',
      };
      this.lastError = null;
    } catch (error) {
      this.lastError = `Update check failed: ${error instanceof Error ? error.message : String(error)}`;
      this.logger.warn(this.lastError);
    }
  }

  private currentVersion(): string {
    const pkg = createRequire(__filename)('../../../package.json') as { version?: string };
    return pkg.version ?? '0.0.0';
  }

  private async findInstalledRuntime(): Promise<InstalledRuntime | null> {
    const homeEnv = this.env['KALIO_HOME'];
    if (!homeEnv) return null;
    const home = resolve(homeEnv);
    const current = JSON.parse(await readFile(join(home, 'current.json'), 'utf8')) as { version?: unknown; runtime?: unknown };
    if (typeof current.version !== 'string' || !current.version) return null;
    const versionsRoot = resolve(home, 'app', 'versions');
    const versionRoot = resolve(versionsRoot, current.version);
    if (!versionRoot.startsWith(versionsRoot + sep)) return null;
    const exe = process.platform === 'win32' ? '.exe' : '';
    const runtimePath = join(versionRoot, 'bin', `${current.runtime === 'bun' ? 'kalio-bun' : 'kalio-node'}${exe}`);
    const updaterPath = join(versionRoot, 'bin', 'kalio-updater.mjs');
    await stat(runtimePath);
    await stat(updaterPath);
    return { home, versionRoot, runtimePath, updaterPath };
  }
}
