import { describe, expect, it, vi } from 'vitest';
import { ClaudeAuthService } from './claude-auth.service';
import { ClaudeApiKeyMissingError } from './claude-auth-env';
import { mkdtempSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

interface Cred { id: string; provider: string; createdAt: number }

function setup(options: { mode?: string; creds?: Cred[]; activeId?: string | null; secret?: { apiKey: string; baseUrl?: string } | null; dbPath?: string }) {
  const settings = new Map<string, string>(options.mode ? [['claude.authMode', options.mode]] : []);
  const appSettings = {
    get: vi.fn(async (key: string) => settings.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => { settings.set(key, value); }),
  };
  const credentials = {
    findAll: vi.fn(async () => options.creds ?? []),
    getActiveCredentialId: vi.fn(async () => options.activeId ?? null),
    getProviderConfigForCredential: vi.fn(async () => options.secret ? { provider: 'anthropic', model: '', ...options.secret } : null),
  };
  // Stand-in for the VFS-owned APP_DATA_DIRECTORY port: <database dir>/<name>, created on demand.
  const appData = { ensure: vi.fn(async (name: string) => {
    const path = join(dirname(options.dbPath ?? './data/kalio.db'), name);
    mkdirSync(path, { recursive: true });
    return path;
  }) };
  const service = new ClaudeAuthService(appSettings as never, credentials as never, appData);
  return { service, credentials, appSettings, appData };
}

describe('ClaudeAuthService', () => {
  it('defaults to subscription: SDK strips the key, CLI inherits the base env untouched', async () => {
    const { service, credentials } = setup({});
    const base = { PATH: '/bin', ANTHROPIC_API_KEY: 'ambient' };
    expect((await service.resolveEnvironment('agent-sdk', base))['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(await service.resolveEnvironment('cli', base)).toEqual(base);
    expect(credentials.findAll).not.toHaveBeenCalled();
  });

  it('apiKey mode uses the saved Anthropic credential, preferring the active one, with an isolated config dir', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-auth-'));
    try {
      const { service, credentials, appData } = setup({
        mode: 'apiKey',
        creds: [
          { id: 'old', provider: 'anthropic', createdAt: 1 },
          { id: 'active', provider: 'anthropic', createdAt: 2 },
          { id: 'oa', provider: 'openai', createdAt: 3 },
        ],
        activeId: 'active',
        secret: { apiKey: 'sk-saved', baseUrl: 'https://api.anthropic.com/v1' },
        dbPath: join(dir, 'kalio.db'),
      });
      const env = await service.resolveEnvironment('cli', { PATH: '/bin', ANTHROPIC_BASE_URL: 'https://gateway.invalid' });
      expect(credentials.getProviderConfigForCredential).toHaveBeenCalledWith('active');
      expect(env['ANTHROPIC_API_KEY']).toBe('sk-saved');
      expect(env['ANTHROPIC_BASE_URL']).toBe('https://api.anthropic.com');
      expect(env['CLAUDE_CONFIG_DIR']).toBe(join(dir, 'claude-config'));
      expect(existsSync(join(dir, 'claude-config'))).toBe(true);
      expect(appData.ensure).toHaveBeenCalledWith('claude-config');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to the newest Anthropic credential when the active one is not Anthropic', async () => {
    const { service, credentials } = setup({
      mode: 'apiKey',
      creds: [{ id: 'a1', provider: 'anthropic', createdAt: 1 }, { id: 'a2', provider: 'anthropic', createdAt: 5 }, { id: 'oa', provider: 'openai', createdAt: 9 }],
      activeId: 'oa',
      secret: { apiKey: 'sk' },
      dbPath: join(tmpdir(), 'kalio-claude-auth-test', 'kalio.db'),
    });
    await service.resolveEnvironment('agent-sdk', {});
    expect(credentials.getProviderConfigForCredential).toHaveBeenCalledWith('a2');
  });

  it.each([
    ['no Anthropic credential saved', { creds: [{ id: 'oa', provider: 'openai', createdAt: 1 }], secret: null }],
    ['credential cannot be decrypted', { creds: [{ id: 'a', provider: 'anthropic', createdAt: 1 }], secret: null }],
    ['credential has an empty key', { creds: [{ id: 'a', provider: 'anthropic', createdAt: 1 }], secret: { apiKey: '' } }],
  ])('apiKey mode fails with a clear error when %s', async (_label, setupOptions) => {
    const { service } = setup({ mode: 'apiKey', ...setupOptions });
    await expect(service.resolveEnvironment('cli', {})).rejects.toBeInstanceOf(ClaudeApiKeyMissingError);
    await expect(service.resolveEnvironment('agent-sdk', {})).rejects.toThrow(/no Anthropic credential is saved/);
  });

  it('persists the mode', async () => {
    const { service } = setup({});
    await service.setMode('apiKey');
    expect(await service.getMode()).toBe('apiKey');
  });
});
