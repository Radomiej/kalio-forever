import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteRelayService } from './remote-relay.service';

class FakeSocket {
  static readonly OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  addEventListener(): void { /* not needed: frames are fed to receive() directly */ }
  send(data: string): void { this.sent.push(data); }
  close(): void { this.readyState = 3; }
}
function harness() {
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'false');
  const chat = { snapshot: vi.fn().mockResolvedValue({ sessions: [], approvals: [] }), session: vi.fn(), decide: vi.fn(), submitPrompt: vi.fn().mockResolvedValue('accepted') };
  const launch = { options: vi.fn().mockResolvedValue({ personas: [{ id: 'default', label: 'Default' }], workflows: [], projects: [], executionProfiles: [], defaults: { personaId: 'default', projectId: 'system:none', executionProfileId: null } }),
    create: vi.fn().mockResolvedValue({ status: 'created', sessionId: 'new-1' }) };
  const service = new RemoteRelayService(chat as never, { getGraph: vi.fn() } as never, launch as never);
  const state = service as unknown as { receive(data: unknown): Promise<void>; socket: FakeSocket; authenticated: boolean; instanceId: string };
  state.instanceId = 'inst';
  state.socket = new FakeSocket();
  state.authenticated = true;
  const send = (type: string, requestId: string | undefined, payload: Record<string, unknown>) =>
    state.receive(JSON.stringify({ v: 1, type, instanceId: 'inst', ...(requestId ? { requestId } : {}), payload }));
  const frames = () => state.socket.sent.map((f) => JSON.parse(f) as { type: string; requestId?: string; payload: Record<string, unknown> })
    .filter((f) => f.type.startsWith('session.') && f.type !== 'session.snapshot');
  return { send, frames, chat, launch };
}

describe('RemoteRelayService session commands', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('creates a session for an authenticated device and returns the correlated result', async () => {
    const { send, frames, launch } = harness();
    await send('session.create', 'r1', { prompt: 'hello', mode: 'workflow', workflowId: 'wf', deviceId: 'dev-1' });
    expect(launch.create).toHaveBeenCalledWith({ mode: 'workflow', prompt: 'hello', workflowId: 'wf', deviceId: 'dev-1' });
    expect(frames()).toEqual([expect.objectContaining({ type: 'session.created', requestId: 'r1', payload: { deviceId: 'dev-1', sessionId: 'new-1' } })]);
  });
  it('REGRESSION: a projection refresh failure after create does not also reject the created session', async () => {
    const { send, frames, chat } = harness();
    chat.snapshot.mockRejectedValue(new Error('db busy'));
    await send('session.create', 'r1', { prompt: 'hello', deviceId: 'dev-1' });
    expect(frames().map((f) => f.type)).toEqual(['session.created']);
  });
  it('returns launch rejections with the reason and the destination device', async () => {
    const { send, frames, launch } = harness();
    launch.create.mockResolvedValueOnce({ status: 'rejected', reason: 'unknown_persona' });
    await send('session.create', 'r1', { prompt: 'x', personaId: 'nope', deviceId: 'dev-1' });
    expect(frames()[0]).toMatchObject({ type: 'session.rejected', requestId: 'r1', payload: { command: 'session.create', reason: 'unknown_persona', deviceId: 'dev-1' } });
  });
  it('rejects oversize prompts and invalid device ids without calling the launcher', async () => {
    const { send, frames, launch } = harness();
    await send('session.create', 'r1', { prompt: 'a'.repeat(9000), deviceId: 'dev-1' });
    await send('session.create', 'r2', { prompt: 'ok', deviceId: 'bad id!' });
    expect(frames().map((f) => f.payload['reason'])).toEqual(['prompt_too_long']);
    expect(launch.create).not.toHaveBeenCalled();
  });
  it('rate limits creates per device (6/min) but not other devices', async () => {
    const { send, frames, launch } = harness();
    for (let i = 0; i < 6; i += 1) await send('session.create', `r${i}`, { prompt: 'x', deviceId: 'dev-1' });
    await send('session.create', 'over', { prompt: 'x', deviceId: 'dev-1' });
    await send('session.create', 'other', { prompt: 'x', deviceId: 'dev-2' });
    expect(launch.create).toHaveBeenCalledTimes(7);
    expect(frames().find((f) => f.requestId === 'over')).toMatchObject({ type: 'session.rejected', payload: { reason: 'rate_limited' } });
    expect(frames().find((f) => f.requestId === 'other')?.type).toBe('session.created');
  });
  it('caps concurrent creations', async () => {
    const { send, frames, launch } = harness();
    const releases: Array<(value: unknown) => void> = [];
    launch.create.mockImplementation(() => new Promise((resolve) => { releases.push(resolve); }));
    const first = send('session.create', 'a', { prompt: 'x', deviceId: 'd1' });
    const second = send('session.create', 'b', { prompt: 'x', deviceId: 'd2' });
    await send('session.create', 'c', { prompt: 'x', deviceId: 'd3' });
    expect(frames().find((f) => f.requestId === 'c')).toMatchObject({ payload: { reason: 'rate_limited' } });
    releases.forEach((release) => release({ status: 'created', sessionId: 's' }));
    await Promise.all([first, second]);
  });
  it('sends create options to the requesting device only', async () => {
    const { send, frames } = harness();
    await send('session.createOptions.get', 'o1', { deviceId: 'dev-1' });
    expect(frames()[0]).toMatchObject({ type: 'session.createOptions', requestId: 'o1', payload: { deviceId: 'dev-1', defaults: { personaId: 'default' } } });
  });
  it('submits a follow-up message through the chat port and rejects unknown sessions', async () => {
    const { send, frames, chat } = harness();
    await send('session.message', 'm1', { sessionId: 's-1', content: 'more', deviceId: 'dev-1' });
    expect(chat.submitPrompt).toHaveBeenCalledWith({ sessionId: 's-1', content: 'more' });
    expect(frames()[0]).toMatchObject({ type: 'session.message.accepted', requestId: 'm1', payload: { sessionId: 's-1', deviceId: 'dev-1' } });
    chat.submitPrompt.mockResolvedValueOnce('session_not_found');
    await send('session.message', 'm2', { sessionId: 'gone', content: 'x', deviceId: 'dev-1' });
    expect(frames()[1]).toMatchObject({ type: 'session.rejected', payload: { reason: 'session_not_found' } });
  });
  it('reports launch_failed when the launcher throws, without leaking the error text', async () => {
    const { send, frames, launch } = harness();
    launch.options.mockRejectedValueOnce(new Error('secret db path'));
    await send('session.createOptions.get', 'o1', { deviceId: 'dev-1' });
    expect(JSON.stringify(frames())).not.toContain('secret');
    expect(frames()[0]).toMatchObject({ type: 'session.rejected', payload: { reason: 'launch_failed' } });
  });
});
