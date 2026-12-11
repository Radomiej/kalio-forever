import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppSettingsService } from '../../database/app-settings.service';
import { DrizzleService } from '../../database/drizzle.service';
import * as schema from '../../database/schema';
import { createCodexNativeBoundary } from './codex-native-boundary';
import { CodexNativeBoundarySettingsController } from './codex-native-boundary-settings.controller';
import { CODEX_WINDOWS_READ_MODE_SETTING, CodexNativeBoundarySettingsService } from './codex-native-boundary-settings.service';

describe('Codex native boundary settings API', () => {
  let sqlite: Database.Database;
  let store: AppSettingsService;
  let service: CodexNativeBoundarySettingsService;
  let controller: CodexNativeBoundarySettingsController;
  const rootAccess = () => {
    const boundary = createCodexNativeBoundary();
    const profile = (boundary.config as Record<string, unknown>)[`permissions.${boundary.permissions}`] as { filesystem: Record<string, string> };
    return profile.filesystem[':root'];
  };

  beforeEach(async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    vi.stubEnv('KALIO_CODEX_WINDOWS_READ_MODE', '');
    vi.stubEnv('KALIO_CODEX_WINDOWS_DENY', '');
    vi.stubEnv('DATABASE_PATH', '');
    sqlite = new Database(':memory:');
    sqlite.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    const db = new DrizzleService(null as never);
    (db as unknown as { db: unknown }).db = drizzle(sqlite, { schema });
    store = new AppSettingsService(db);
    service = new CodexNativeBoundarySettingsService(store);
    await service.onModuleInit();
    controller = new CodexNativeBoundarySettingsController(service);
  });
  afterEach(() => {
    service.onModuleDestroy();
    sqlite.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults off, persists both values and hydrates the synchronous default boundary after restart', async () => {
    expect(controller.get()).toEqual({ platform: 'win32', windowsReadModeEnabled: false, environmentOverride: false, effectiveWindowsReadMode: false });
    expect(rootAccess()).toBe('deny');
    await expect(controller.update({ windowsReadModeEnabled: true })).resolves.toMatchObject({ windowsReadModeEnabled: true, effectiveWindowsReadMode: true });
    await expect(store.get(CODEX_WINDOWS_READ_MODE_SETTING)).resolves.toBe('true');
    expect(rootAccess()).toBe('read');
    service.onModuleDestroy();
    expect(rootAccess()).toBe('deny');
    service = new CodexNativeBoundarySettingsService(store);
    await service.onModuleInit();
    controller = new CodexNativeBoundarySettingsController(service);
    expect(controller.get().windowsReadModeEnabled).toBe(true);
    expect(rootAccess()).toBe('read');
    await controller.update({ windowsReadModeEnabled: false });
    await expect(store.get(CODEX_WINDOWS_READ_MODE_SETTING)).resolves.toBe('false');
    expect(rootAccess()).toBe('deny');
  });

  it('reports the env override even with a persisted off setting', async () => {
    vi.stubEnv('KALIO_CODEX_WINDOWS_READ_MODE', 'deny-list');
    await controller.update({ windowsReadModeEnabled: false });
    expect(controller.get()).toMatchObject({ environmentOverride: true, windowsReadModeEnabled: false, effectiveWindowsReadMode: true });
    expect(rootAccess()).toBe('read');
  });

  it.each(['linux', 'darwin'])('reports %s and keeps the mode ineffective despite both opt-ins', async (platform) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    vi.stubEnv('KALIO_CODEX_WINDOWS_READ_MODE', 'deny-list');
    await controller.update({ windowsReadModeEnabled: true });
    expect(controller.get()).toMatchObject({ platform, windowsReadModeEnabled: true, effectiveWindowsReadMode: false });
    expect(rootAccess()).toBe('deny');
  });

  it.each([undefined, null, 'true', 1, {}, []])('rejects a non-boolean flag: %j', (value) => {
    expect(() => controller.update({ windowsReadModeEnabled: value })).toThrow('windowsReadModeEnabled must be a boolean');
    expect(controller.get().windowsReadModeEnabled).toBe(false);
  });

  it('rejects missing/null bodies and does not change policy after a failed write', async () => {
    expect(() => controller.update(null)).toThrow('must be a boolean');
    vi.spyOn(store, 'set').mockRejectedValueOnce(new Error('database unavailable'));
    await expect(controller.update({ windowsReadModeEnabled: true })).rejects.toThrow('database unavailable');
    expect(rootAccess()).toBe('deny');
    await expect(store.get(CODEX_WINDOWS_READ_MODE_SETTING)).resolves.toBeNull();
  });
});
