import { describe, expect, it, vi } from 'vitest';
import { RemoteLaunchProfileAdapter } from './remote-launch.profile-adapter';

describe('RemoteLaunchProfileAdapter', () => {
  it('delegates list, default id and direct resolution', async () => {
    const profiles = { list: vi.fn().mockResolvedValue([{ id: 'p' }]), resolveDirect: vi.fn().mockResolvedValue({ id: 'r', secret: 'x' }) };
    const defaults = { getId: vi.fn().mockResolvedValue('p') };
    const adapter = new RemoteLaunchProfileAdapter(profiles as never, defaults as never);
    await expect(adapter.list()).resolves.toEqual([{ id: 'p' }]);
    await expect(adapter.defaultId()).resolves.toBe('p');
    await expect(adapter.resolveDirect('c1', 'm')).resolves.toEqual({ id: 'r' });
    expect(profiles.resolveDirect).toHaveBeenCalledWith({ credentialId: 'c1', model: 'm' });
  });
});
