import { describe, expect, it, vi } from 'vitest';
import { RemoteLaunchChatAdapter } from './remote-launch.chat-adapter';

function build() {
  const sessions = { list: vi.fn().mockResolvedValue([{ id: 's' }]), create: vi.fn().mockResolvedValue({ id: 'new', title: 'x' }), update: vi.fn().mockResolvedValue(undefined) };
  const projects = { list: vi.fn().mockResolvedValue([{ id: 'p', name: 'Alpha', path: '/a' }]), assertAssignable: vi.fn().mockResolvedValue({ id: 'p', path: '/a' }) };
  return { adapter: new RemoteLaunchChatAdapter(sessions as never, projects as never), sessions, projects };
}
describe('RemoteLaunchChatAdapter', () => {
  it('maps projects to id and label only', async () => {
    await expect(build().adapter.listProjects()).resolves.toEqual([{ id: 'p', label: 'Alpha' }]);
  });
  it('lists sessions with the requested limit', async () => {
    const { adapter, sessions } = build();
    await adapter.listSessions(500);
    expect(sessions.list).toHaveBeenCalledWith({ limit: 500 });
  });
  it('creates and updates sessions, returning only the id', async () => {
    const { adapter, sessions } = build();
    await expect(adapter.createSession({ personaId: 'default' })).resolves.toEqual({ id: 'new' });
    await adapter.updateSession('new', { personaId: 'default' });
    expect(sessions.update).toHaveBeenCalledWith('new', { personaId: 'default' });
  });
  it('returns the project path and propagates assignability errors', async () => {
    const { adapter, projects } = build();
    await expect(adapter.assertProjectAssignable('p')).resolves.toEqual({ path: '/a' });
    projects.assertAssignable.mockRejectedValueOnce(new Error('nope'));
    await expect(adapter.assertProjectAssignable('x')).rejects.toThrow('nope');
  });
});
