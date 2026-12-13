import { describe, expect, it, vi } from 'vitest';
import { RemoteLaunchPersonaAdapter } from './remote-launch.persona-adapter';

describe('RemoteLaunchPersonaAdapter', () => {
  it('exposes id, name and optional profile id only', async () => {
    const personas = { findAll: vi.fn().mockResolvedValue([{ id: 'a', name: 'A', systemPrompt: 'SECRET' }, { id: 'b', name: 'B', executionProfileId: 'p1' }]) };
    const result = await new RemoteLaunchPersonaAdapter(personas as never).list();
    expect(result).toEqual([{ id: 'a', label: 'A' }, { id: 'b', label: 'B', executionProfileId: 'p1' }]);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
});
