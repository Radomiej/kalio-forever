import { describe, expect, it, vi } from 'vitest';
import { RemoteLaunchCredentialAdapter } from './remote-launch.credential-adapter';

describe('RemoteLaunchCredentialAdapter', () => {
  it('returns only id, provider and model of non-mock credentials with a model', async () => {
    const credentials = { findAll: vi.fn().mockResolvedValue([
      { id: 'c1', provider: 'OpenRouter', model: 'x/y', apiKey: 'SECRET' }, { id: 'c2', provider: 'mock', model: 'm' }, { id: 'c3', provider: 'p' }]) };
    const result = await new RemoteLaunchCredentialAdapter(credentials as never).listApiCredentials();
    expect(result).toEqual([{ id: 'c1', provider: 'OpenRouter', model: 'x/y' }]);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
});
