import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '../../database/schema';
import { DrizzleService } from '../../database/drizzle.service';
import { AppSettingsService } from '../../database/app-settings.service';
import { DecisionSettingsService } from '../../common/decision-settings.service';
import { hitlRolesUsingPersona } from '../../database/hitl-persona-references';
import { HitlConfigService } from './hitl-config.service';

// T-09B parity: the delete guard must see exactly the roles updateConfig validates.
function makeAppSettings(): AppSettingsService {
  const sqlite = new Database(':memory:');
  sqlite.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);');
  const drizzleSvc = new DrizzleService(null as never);
  (drizzleSvc as unknown as { db: unknown }).db = drizzle(sqlite, { schema });
  return new AppSettingsService(drizzleSvc);
}

describe('HITL persona references parity with HitlConfigService (T-09B)', () => {
  let appSettings: AppSettingsService;
  let service: HitlConfigService;
  const roles = async (id: string) => hitlRolesUsingPersona(await appSettings.getAll('hitl.'), id);

  beforeEach(() => {
    appSettings = makeAppSettings();
    const credentials = {
      getProviderConfigForCredential: vi.fn().mockResolvedValue({ provider: 'openrouter', apiKey: 'k', model: '' }),
      findAll: vi.fn().mockResolvedValue([{ id: 'openrouter-management', provider: 'openrouter', createdAt: 1 }]),
    };
    const decisions = new DecisionSettingsService(appSettings, credentials as never);
    const personas = { findOne: vi.fn(async (id: string) => ({ id })) };
    service = new HitlConfigService(appSettings, personas as never, decisions, { resolveEvaluationProfile: vi.fn() } as never);
  });

  it('auto mode: the approval persona is in use', async () => {
    await service.updateConfig({ mode: 'auto', autoPersonaId: 'p1' });
    expect(await roles('p1')).toEqual(['approval persona']);
  });

  it('jev with persona fallback: the approval persona is in use; without it, not', async () => {
    await service.updateConfig({ mode: 'jev', autoPersonaId: 'p1', jevFallbackToPersona: true });
    expect(await roles('p1')).toEqual(['approval persona']);
    await service.updateConfig({ mode: 'jev', jevFallbackToPersona: false });
    expect(await roles('p1')).toEqual([]);
  });

  it('manual after auto keeps the stored approval id but it is not in use', async () => {
    await service.updateConfig({ mode: 'auto', autoPersonaId: 'p1' });
    await service.updateConfig({ mode: 'manual' });
    expect(await appSettings.get('hitl.autoPersonaId')).toBe('p1');
    expect(await roles('p1')).toEqual([]);
  });

  it('ollama with a stored approval id: not in use', async () => {
    await service.updateConfig({ mode: 'auto', autoPersonaId: 'p1' });
    await appSettings.set('hitl.mode', 'ollama');
    expect((await service.getConfig()).mode).toBe('ollama');
    expect(await roles('p1')).toEqual([]);
  });

  it('representative and external policy roles', async () => {
    await service.updateConfig({
      mode: 'manual', unattendedFallback: 'representative', representativePersonaId: 'p2',
      externalPolicyEnabled: true, externalPolicyPersonaId: 'p2',
    });
    expect(await roles('p2')).toEqual(['representative', 'external policy persona']);
    await service.updateConfig({ mode: 'manual', unattendedFallback: 'pause', externalPolicyEnabled: false });
    expect(await roles('p2')).toEqual([]);
  });

  describe('inverse: updateConfig rejects a missing persona exactly when the guard would call it in use', () => {
    const ROLES = [
      ['approval persona', 'autoPersonaId'],
      ['representative', 'representativePersonaId'],
      ['external policy persona', 'externalPolicyPersonaId'],
    ] as const;
    const MODES = ['manual', 'auto', 'bypass', 'jev', 'ollama'] as const;
    const cases = MODES.flatMap((mode) => [true, false].flatMap((jevFallbackToPersona) =>
      (['pause', 'representative'] as const).flatMap((unattendedFallback) => [true, false].flatMap((externalPolicyEnabled) =>
        ROLES.map(([role, field]) => ({ mode, jevFallbackToPersona, unattendedFallback, externalPolicyEnabled, role, field }))))));

    it.each(cases)('$mode fallback=$jevFallbackToPersona unattended=$unattendedFallback external=$externalPolicyEnabled, $role missing',
      async ({ mode, jevFallbackToPersona, unattendedFallback, externalPolicyEnabled, role, field }) => {
        const settings = makeAppSettings();
        const decisions = { resolve: vi.fn(async () => ({ protocol: mode === 'ollama' ? 'ollama-chat' : 'jev-decisions' })) };
        const personas = { findOne: vi.fn(async (id: string) => {
          if (id === 'gone') throw new Error('not found');
          return { id };
        }) };
        const strict = new HitlConfigService(settings, personas as never, decisions as never, { resolveEvaluationProfile: vi.fn() } as never);
        const dto = {
          mode, jevFallbackToPersona, unattendedFallback, externalPolicyEnabled,
          autoPersonaId: 'ok', representativePersonaId: 'ok', externalPolicyPersonaId: 'ok',
          [field]: 'gone',
        };
        const stored: Record<string, string> = {
          'hitl.mode': mode, 'hitl.jevFallbackToPersona': String(jevFallbackToPersona),
          'hitl.unattendedFallback': unattendedFallback, 'hitl.externalPolicyEnabled': String(externalPolicyEnabled),
          'hitl.autoPersonaId': dto.autoPersonaId, 'hitl.representativePersonaId': dto.representativePersonaId,
          'hitl.externalPolicyPersonaId': dto.externalPolicyPersonaId,
        };
        const guarded = hitlRolesUsingPersona(stored, 'gone').includes(role);
        const outcome = await strict.updateConfig(dto).then(() => 'saved', (err: unknown) => (err as Error).message);
        expect(outcome === 'Auto HITL persona "gone" was not found.').toBe(guarded);
        if (!guarded) expect(outcome).toBe('saved');
      });

    it('missing rows default to inactive roles in both the guard and getConfig', async () => {
      expect(await service.getConfig()).toMatchObject({
        mode: 'manual', jevFallbackToPersona: false, unattendedFallback: 'pause', externalPolicyEnabled: false,
      });
      expect(hitlRolesUsingPersona({ 'hitl.autoPersonaId': 'p1', 'hitl.representativePersonaId': 'p1', 'hitl.externalPolicyPersonaId': 'p1' }, 'p1')).toEqual([]);
    });
  });
});
