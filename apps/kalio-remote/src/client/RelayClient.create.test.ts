import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelayClient } from './RelayClient';
import { describeRejection, parseCreateOptions } from '../protocol';

class MockWebSocket {
  static OPEN = 1;
  static all: MockWebSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null; onmessage: ((event: { data: string }) => void) | null = null; onclose: (() => void) | null = null; onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(readonly url: URL) { MockWebSocket.all.push(this); }
  send(value: string): void { this.sent.push(value); }
  close(): void { this.readyState = 3; this.onclose?.(); }
  receive(value: unknown): void { this.onmessage?.({ data: JSON.stringify(value) }); }
}
const snapshot = (sequence: number) => ({ v: 1, type: 'snapshot', instanceId: 'one', sequence, payload: { instance: { id: 'one', name: 'one' }, sessions: [], approvals: [] } });
function online() {
  vi.stubGlobal('WebSocket', MockWebSocket);
  const relay = new RelayClient('https://relay.example.test', { v: 1, instanceId: 'one', deviceId: 'dev', token: 't' });
  relay.connect();
  const socket = MockWebSocket.all[0]!;
  socket.onopen?.();
  socket.receive({ v: 1, type: 'auth.accepted', instanceId: 'one' });
  socket.receive(snapshot(1));
  return { relay, socket };
}
const lastFrame = (socket: MockWebSocket) => JSON.parse(socket.sent.at(-1)!) as { type: string; requestId: string } & Record<string, unknown>;
const optionsPayload = { personas: [{ id: 'default', label: 'Default' }], workflows: [], projects: [], executionProfiles: [], defaults: { personaId: 'default', projectId: 'system:none', executionProfileId: null } };
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); MockWebSocket.all = []; });

describe('RelayClient session commands', () => {
  it('sends session.create and resolves with the correlated session id', async () => {
    const { relay, socket } = online();
    const created = relay.createSession({ mode: 'chat', prompt: 'hi', personaId: 'default' });
    const frame = lastFrame(socket);
    expect(frame).toMatchObject({ v: 1, type: 'session.create', instanceId: 'one', mode: 'chat', prompt: 'hi', personaId: 'default' });
    socket.receive({ v: 1, type: 'session.created', instanceId: 'one', requestId: 'someone-else', payload: { sessionId: 'wrong' } });
    socket.receive({ v: 1, type: 'session.created', instanceId: 'one', requestId: frame.requestId, payload: { sessionId: 'new-1' } });
    await expect(created).resolves.toBe('new-1');
  });
  it('rejects with a Polish message when Kalio or the relay rejects the command', async () => {
    const { relay, socket } = online();
    const created = relay.createSession({ mode: 'chat', prompt: 'hi' });
    socket.receive({ v: 1, type: 'session.rejected', instanceId: 'one', requestId: lastFrame(socket).requestId, payload: { command: 'session.create', reason: 'rate_limited' } });
    await expect(created).rejects.toThrow('Too many attempts');
  });
  it('requests options and validates the payload shape', async () => {
    const { relay, socket } = online();
    const options = relay.requestCreateOptions();
    expect(lastFrame(socket).type).toBe('session.createOptions.get');
    socket.receive({ v: 1, type: 'session.createOptions', instanceId: 'one', requestId: lastFrame(socket).requestId, payload: optionsPayload });
    await expect(options).resolves.toMatchObject({ defaults: { personaId: 'default', executionProfileId: null } });
    const bad = relay.requestCreateOptions();
    socket.receive({ v: 1, type: 'session.createOptions', instanceId: 'one', requestId: lastFrame(socket).requestId, payload: { personas: 'x' } });
    await expect(bad).rejects.toThrow('unreadable chat options');
  });
  it('sends follow-up messages and resolves on acceptance', async () => {
    const { relay, socket } = online();
    const sent = relay.sendMessage('s-1', 'more');
    expect(lastFrame(socket)).toMatchObject({ type: 'session.message', sessionId: 's-1', content: 'more' });
    socket.receive({ v: 1, type: 'session.message.accepted', instanceId: 'one', requestId: lastFrame(socket).requestId, payload: { sessionId: 's-1' } });
    await expect(sent).resolves.toBeUndefined();
  });
  it('refuses to send while the host is offline and fails pending commands when it goes offline or disconnects', async () => {
    const { relay, socket } = online();
    const pending = relay.createSession({ mode: 'chat', prompt: 'hi' });
    socket.receive({ v: 1, type: 'instance.offline', instanceId: 'one' });
    await expect(pending).rejects.toThrow('Kalio is offline');
    expect(relay.canCommand()).toBe(false);
    const sentBefore = socket.sent.length;
    await expect(relay.createSession({ mode: 'chat', prompt: 'hi' })).rejects.toThrow('Kalio is offline');
    expect(socket.sent.length).toBe(sentBefore);
  });
  it('fails on socket close and times out silent commands', async () => {
    const { relay, socket } = online();
    vi.useFakeTimers();
    const slow = relay.createSession({ mode: 'chat', prompt: 'hi' });
    const assertion = expect(slow).rejects.toThrow('did not answer');
    await vi.advanceTimersByTimeAsync(60_001);
    await assertion;
    const dropped = relay.createSession({ mode: 'chat', prompt: 'hi' });
    const droppedAssertion = expect(dropped).rejects.toThrow('connection to the relay was lost');
    socket.close();
    await droppedAssertion;
    relay.disconnect();
  });
});

describe('create option parsing', () => {
  it('rejects malformed options and keeps persona profile recommendations', () => {
    expect(parseCreateOptions({ ...optionsPayload, personas: [{ id: 'p', label: 'P', executionProfileId: 'x' }] })?.personas[0]).toEqual({ id: 'p', label: 'P', executionProfileId: 'x' });
    expect(parseCreateOptions({ ...optionsPayload, projects: [{ id: 1 }] })).toBeNull();
    expect(parseCreateOptions(null)).toBeNull();
  });
  it('maps known rejection reasons to Polish copy and keeps unknown ones visible', () => {
    expect(describeRejection('prompt_too_long')).toContain('too long');
    expect(describeRejection('weird')).toContain('weird');
  });
});
