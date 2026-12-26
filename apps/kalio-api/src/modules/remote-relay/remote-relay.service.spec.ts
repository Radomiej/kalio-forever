import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostname } from 'node:os';
import { MAX_FRAME_BYTES } from './remote-relay-payload';
import { RemoteRelayController } from './remote-relay.controller';
import { RemoteRelayService } from './remote-relay.service';

type Listener = (event: { data?: unknown }) => void;
class FakeWebSocket {
  static readonly OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  listeners = new Map<string, Listener>();
  addEventListener(type: string, listener: Listener): void { this.listeners.set(type, listener); }
  send(data: string): void { this.sent.push(data); }
  close(): void { this.readyState = 3; }
  emit(type: string, event: { data?: unknown } = {}): void { this.listeners.get(type)?.(event); }
}
function createService() {
  const chat = { snapshot: vi.fn().mockResolvedValue({ sessions: [], approvals: [] }), session: vi.fn().mockResolvedValue(null), decide: vi.fn(), submitPrompt: vi.fn() };
  const architecture = { getGraph: vi.fn().mockResolvedValue(null) };
  const launch = { options: vi.fn(), create: vi.fn() };
  return { service: new RemoteRelayService(chat as never, architecture as never, launch as never), chat };
}
function enableRelay(): void {
  vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'true');
  vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_ID', 'instance-1');
  vi.stubEnv('KALIO_REMOTE_RELAY_TOKEN', 'a'.repeat(64));
  vi.stubEnv('KALIO_REMOTE_RELAY_URL', 'wss://relay.example/v1/agent/instance-1');
}
function internal(service: RemoteRelayService): {
  receive(data: unknown): Promise<void>;
  socket: FakeWebSocket | null;
  authenticated: boolean;
  instanceId: string;
  refreshProjection(force: boolean): Promise<void>;
  connectionGeneration: number;
  refreshInFlight: { generation: number; promise: Promise<void> } | undefined;
} {
  return service as unknown as { receive(data: unknown): Promise<void>; socket: FakeWebSocket | null; authenticated: boolean; instanceId: string; refreshProjection(force: boolean): Promise<void>; connectionGeneration: number; refreshInFlight: { generation: number; promise: Promise<void> } | undefined };
}

function watchConnection(service: RemoteRelayService) {
  vi.stubGlobal('WebSocket', FakeWebSocket);
  const state = internal(service);
  state.instanceId = 'instance-1';
  const socket = new FakeWebSocket();
  state.socket = socket;
  state.authenticated = true;
  const watch = (sessionId: string) => state.receive(JSON.stringify({
    v: 1, type: 'session.watch', instanceId: 'instance-1', requestId: 'watch',
    payload: { sessionId, deviceId: 'device' },
  }));
  return { state, socket, watch };
}

function watchFrames(socket: FakeWebSocket) {
  return socket.sent.map((frame) => JSON.parse(frame) as { type: string; requestId?: string; payload?: unknown })
    .filter((frame) => frame.type === 'session.snapshot');
}

describe('RemoteRelayService protocol lifecycle', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('publishes the computer name when no explicit instance name is configured', async () => {
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_NAME', '  ');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_ID', 'qa-host');
    const { service } = createService();
    await expect(service.snapshot()).resolves.toMatchObject({ instance: { id: 'qa-host', name: hostname() } });
  });

  it('accepts 1 or true (case-insensitive) as the enabled flag and rejects other values', () => {
    vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'true');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_ID', 'instance-1');
    vi.stubEnv('KALIO_REMOTE_RELAY_TOKEN', 'a'.repeat(64));
    vi.stubEnv('KALIO_REMOTE_RELAY_URL', 'ws://127.0.0.1:1/v1/agent/instance-1');
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor() { super(); sockets.push(this); } });
    for (const [value, connects] of [['1', true], [' TRUE ', true], ['yes', false], ['0', false], ['', false]] as const) {
      sockets.length = 0;
      vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', value);
      const { service } = createService();
      service.onModuleInit();
      expect(sockets.length > 0, value).toBe(connects);
      service.onModuleDestroy();
    }
  });

  it('answers a pairing request with 503 and a reason while the relay is not connected', async () => {
    const { service } = createService();
    await expect(new RemoteRelayController(service).createPairing()).rejects.toMatchObject({
      status: 503, message: expect.stringContaining('not connected to the relay'),
    });
  });

  it('stays disconnected when the feature flag is disabled', () => {
    vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'false');
    const socketCtor = vi.fn();
    vi.stubGlobal('WebSocket', socketCtor);
    const { service } = createService();
    service.onModuleInit();
    expect(socketCtor).not.toHaveBeenCalled();
  });

  it('sends the configured first-frame credential and waits for auth.accepted', async () => {
    vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'true');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_ID', 'instance-1');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_NAME', 'Kalio');
    vi.stubEnv('KALIO_REMOTE_RELAY_TOKEN', 'a'.repeat(64));
    vi.stubEnv('KALIO_REMOTE_RELAY_URL', 'wss://relay.example/v1/agent/instance-1');
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket {
      constructor() { super(); sockets.push(this); }
    });
    const { service, chat } = createService();
    service.onModuleInit();
    const socket = sockets[0]!;
    socket.emit('open');
    const auth = JSON.parse(socket.sent[0]!) as { type: string; payload: { token: string } };
    expect(auth.type).toBe('agent.authenticate');
    expect(auth.payload.token).toBe('a'.repeat(64));
    expect(chat.snapshot).not.toHaveBeenCalled();
    await internal(service).receive(JSON.stringify({ v: 1, type: 'auth.accepted', instanceId: 'instance-1' }));
    expect(chat.snapshot).toHaveBeenCalledTimes(1);
    expect(internal(service).authenticated).toBe(true);
    service.onModuleDestroy();
  });

  it('ignores malformed, wrong-version, and cross-instance frames without projection calls', async () => {
    vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'false');
    const { service, chat } = createService();
    const receive = internal(service).receive.bind(internal(service));
    await receive('{');
    await receive({ v: 1, type: 'session.watch', instanceId: 'instance-1' });
    await receive(JSON.stringify({ v: 2, type: 'session.watch', instanceId: 'instance-1' }));
    await receive(JSON.stringify({ v: 1, type: 'session.watch', instanceId: 'other-instance' }));
    expect(chat.snapshot).not.toHaveBeenCalled();
    expect(chat.session).not.toHaveBeenCalled();
  });
  it('preserves each watched device requestId on initial and live session snapshots', async () => {
    vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'false');
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { service } = createService();
    const state = internal(service);
    state.instanceId = 'instance-1';
    state.socket = new FakeWebSocket();
    state.authenticated = true;
    const watch = { v: 1, type: 'session.watch', instanceId: 'instance-1', requestId: 'watch-1',
      payload: { sessionId: 'session-1', deviceId: 'device-1' } };
    await state.receive(JSON.stringify(watch));
    await state.refreshProjection(true);
    const snapshots = state.socket.sent.map((frame) => JSON.parse(frame) as { type: string; requestId?: string });
    expect(snapshots.filter((frame) => frame.type === 'session.snapshot').map((frame) => frame.requestId))
      .toEqual(['watch-1', 'watch-1']);
    service.onModuleDestroy();
  });

  it('ignores an in-flight watch after replacement, even when its request ID is reused', async () => {
    const { service, chat } = createService();
    const { state, socket, watch } = watchConnection(service);
    let releaseOld!: (session: null) => void;
    chat.session.mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }));
    const old = watch('old');
    await watch('current');
    releaseOld(null);
    await old;
    await state.refreshProjection(true);
    expect(chat.session.mock.calls).toEqual([['old'], ['current'], ['current']]);
    expect(watchFrames(socket)).toEqual([
      expect.objectContaining({ requestId: 'watch', payload: { deviceId: 'device', session: null, error: 'session_not_found' } }),
      expect.objectContaining({ requestId: 'watch', payload: { deviceId: 'device', session: null, error: 'session_not_found' } }),
    ]);
  });

  it('drops late refreshes across unwatch and socket replacement while reporting current failures', async () => {
    const { service, chat } = createService();
    const { state, socket, watch } = watchConnection(service);
    await watch('initial');
    socket.sent.length = 0;
    let rejectOld!: (error: Error) => void;
    chat.session.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }));
    const oldRefresh = state.refreshProjection(true);
    await vi.waitFor(() => expect(chat.session).toHaveBeenCalledTimes(2));
    await state.receive(JSON.stringify({ v: 1, type: 'session.unwatch', instanceId: 'instance-1', payload: { deviceId: 'device' } }));
    state.socket = new FakeWebSocket();
    state.connectionGeneration += 1;
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    chat.session.mockRejectedValueOnce(new Error('internal projection data'));
    await watch('current');
    expect(warning.mock.calls).toEqual([['Remote watched session projection failed']]);
    warning.mockRestore();
    rejectOld(new Error('old socket projection'));
    await oldRefresh;
    expect(watchFrames(socket)).toEqual([]);
    expect(watchFrames(state.socket)).toEqual([
      expect.objectContaining({ requestId: 'watch', payload: { deviceId: 'device', session: null, error: 'projection_failed' } }),
    ]);
    await state.refreshProjection(false);
    expect(watchFrames(state.socket).at(-1)?.payload).toEqual({ deviceId: 'device', session: null, error: 'session_not_found' });
  });

  it('retries overview hydration when the first authenticated projection fails', async () => {
    vi.useFakeTimers();
    const { service, chat } = createService();
    const { state, socket } = watchConnection(service);
    state.authenticated = false;
    chat.snapshot.mockRejectedValueOnce(new Error('not ready'));
    await expect(state.receive(JSON.stringify({ v: 1, type: 'auth.accepted', instanceId: 'instance-1' }))).rejects.toThrow('not ready');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(socket.sent.map((frame) => (JSON.parse(frame) as { type: string }).type)).toEqual(['snapshot']);
    service.onModuleDestroy();
  });

  it('sends an unchanged authoritative snapshot heartbeat every ten seconds', async () => {
    vi.useFakeTimers();
    vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'true');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_ID', 'instance-1');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_NAME', 'Kalio');
    vi.stubEnv('KALIO_REMOTE_RELAY_TOKEN', 'a'.repeat(64));
    vi.stubEnv('KALIO_REMOTE_RELAY_URL', 'wss://relay.example/v1/agent/instance-1');
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor() { super(); sockets.push(this); } });
    const { service } = createService();
    service.onModuleInit();
    const socket = sockets[0]!;
    socket.emit('open');
    await internal(service).receive(JSON.stringify({ v: 1, type: 'auth.accepted', instanceId: 'instance-1' }));
    const snapshotCount = () => socket.sent.map((frame) => JSON.parse(frame) as { type: string })
      .filter((frame) => frame.type === 'snapshot').length;
    expect(snapshotCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(snapshotCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(snapshotCount()).toBe(2);
    await internal(service).receive(JSON.stringify({ v: 1, type: 'auth.accepted', instanceId: 'instance-1' }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(snapshotCount()).toBe(3);
    service.onModuleDestroy();
  });

  it('shares one in-flight projection refresh across timer ticks', async () => {
    const { service, chat } = createService();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const state = internal(service);
    state.authenticated = true;
    state.socket = new FakeWebSocket();
    let release!: (value: { sessions: []; approvals: [] }) => void;
    chat.snapshot.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const first = state.refreshProjection(false);
    const second = state.refreshProjection(false);
    expect(chat.snapshot).toHaveBeenCalledTimes(1);
    release({ sessions: [], approvals: [] });
    await Promise.all([first, second]);
  });

  it('does not send an old refresh to a new socket or clear the new generation singleflight', async () => {
    const { service, chat } = createService();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const state = internal(service);
    state.instanceId = 'instance-1';
    const oldSocket = new FakeWebSocket();
    state.socket = oldSocket;
    state.authenticated = true;
    state.connectionGeneration = 1;
    let releaseOld!: (value: { sessions: []; approvals: [] }) => void;
    let releaseNew!: (value: { sessions: []; approvals: [] }) => void;
    chat.snapshot.mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { releaseNew = resolve; }));
    const oldRefresh = state.refreshProjection(true);

    state.authenticated = false;
    state.socket = null;
    state.connectionGeneration += 1;
    state.refreshInFlight = undefined;
    const newSocket = new FakeWebSocket();
    state.socket = newSocket;
    state.authenticated = true;
    state.connectionGeneration += 1;
    const newRefresh = state.refreshProjection(true);

    releaseOld({ sessions: [], approvals: [] });
    await oldRefresh;
    expect(oldSocket.sent).toHaveLength(0);
    expect(newSocket.sent).toHaveLength(0);
    expect(internal(service).refreshInFlight?.promise).toBe(newRefresh);

    releaseNew({ sessions: [], approvals: [] });
    await newRefresh;
    expect(newSocket.sent.map((frame) => (JSON.parse(frame) as { type: string }).type)).toEqual(['snapshot']);
  });

  it('backs off instead of retrying twice a second when the relay refuses the token', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    enableRelay();
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor() { super(); sockets.push(this); } });
    const { service } = createService();
    service.onModuleInit();
    for (const delay of [500, 1_000, 2_000, 4_000]) {
      const count = sockets.length;
      sockets.at(-1)!.emit('open');
      sockets.at(-1)!.emit('close');
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sockets).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(count + 1);
    }
    expect(warn.mock.calls.flat().join(' ')).toContain('KALIO_RELAY_AGENTS_JSON');
    service.onModuleDestroy();
    vi.restoreAllMocks();
  });

  it.each([[true, 2], [false, 1]])('reconnects after silence only when the relay used to answer pings (%s)', async (answers, connections) => {
    vi.useFakeTimers();
    enableRelay();
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor() { super(); sockets.push(this); } });
    const { service } = createService();
    service.onModuleInit();
    sockets[0]!.emit('open');
    const frame = (type: string) => JSON.stringify({ v: 1, type, instanceId: 'instance-1' });
    await internal(service).receive(frame('auth.accepted'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sockets[0]!.sent.some((sent) => sent.includes('"ping"'))).toBe(true);
    if (answers) await internal(service).receive(frame('pong'));
    await vi.advanceTimersByTimeAsync(64_000);
    expect(sockets).toHaveLength(connections);
    service.onModuleDestroy();
  });

  it('REGRESSION: a chat larger than one relay frame is shortened instead of dropping the connection', async () => {
    const { service, chat } = createService();
    const { socket, watch } = watchConnection(service);
    const messages = Array.from({ length: 200 }, (_, index) => ({
      id: `m${index}`, sessionId: 's', role: 'tool_result', content: `${index} ${'🙂'.repeat(20_000)}`, createdAt: index,
    }));
    chat.session.mockResolvedValue({ session: { id: 's', title: 'Long', updatedAt: 1, active: false }, messages, architectureRunIds: [] });
    await watch('s');
    const sent = socket.sent.at(-1)!;
    expect(Buffer.byteLength(sent)).toBeLessThan(MAX_FRAME_BYTES / 2);
    expect(sent).not.toMatch(/\\ud[89a-f]/i);
    const payload = (JSON.parse(sent) as { payload: { messages: Array<{ id: string; content: string }>; omittedMessages: number } }).payload;
    expect(payload.messages.at(-1)!.id).toBe('m199');
    expect(payload.messages.at(-1)!.content).toContain('[Shortened for Remote');
    expect(payload.omittedMessages).toBe(200 - payload.messages.length);
  });

  it('never sends a frame above the relay limit', async () => {
    const { service, chat } = createService();
    const { state, socket } = watchConnection(service);
    chat.snapshot.mockResolvedValue({ sessions: [{ id: 's', title: 'x'.repeat(MAX_FRAME_BYTES) }], approvals: [] });
    await state.refreshProjection(true);
    expect(socket.sent).toEqual([]);
  });

  it('survives a failed connect while the relay is down and schedules a reconnect', async () => {
    vi.useFakeTimers();
    vi.stubEnv('KALIO_REMOTE_RELAY_ENABLED', 'true');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_ID', 'instance-1');
    vi.stubEnv('KALIO_REMOTE_RELAY_INSTANCE_NAME', 'Kalio');
    vi.stubEnv('KALIO_REMOTE_RELAY_TOKEN', 'a'.repeat(64));
    vi.stubEnv('KALIO_REMOTE_RELAY_URL', 'ws://127.0.0.1:1/v1/agent/instance-1');
    const sockets: FakeWebSocket[] = [];
    // Mirrors Node/undici: a refused connect fires only 'error' (no 'close'), and close() while
    // CONNECTING fires 'error' again.
    vi.stubGlobal('WebSocket', class extends FakeWebSocket {
      override readyState = 0;
      constructor() { super(); sockets.push(this); }
      override close(): void { if (this.readyState === 0) this.emit('error'); this.readyState = 3; }
    });
    const { service } = createService();
    service.onModuleInit();
    expect(() => sockets[0]!.emit('error')).not.toThrow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(2);
    expect(() => sockets[1]!.emit('error')).not.toThrow();
    service.onModuleDestroy();
  });

  it('forwards a valid route_decision optionId and rejects malformed ones without deciding', async () => {
    const { service, chat } = createService();
    const { state, socket } = watchConnection(service);
    chat.decide.mockResolvedValue({ status: 'settled' });
    const base = { approvalId: 'a1', revision: 'r1', argsSha256: 'h', decision: 'approve', deviceId: 'device' };
    const decide = (requestId: string, extra: Record<string, unknown>) => state.receive(JSON.stringify({
      v: 1, type: 'approval.decide', instanceId: 'instance-1', requestId, payload: { ...base, ...extra },
    }));
    await decide('plain', {});
    expect(chat.decide).toHaveBeenLastCalledWith(base);
    await decide('picked', { optionId: 'node-2' });
    expect(chat.decide).toHaveBeenLastCalledWith({ ...base, optionId: 'node-2' });
    for (const optionId of ['', 'x'.repeat(129), 'bad id', 7, null]) await decide('bad', { optionId });
    expect(chat.decide).toHaveBeenCalledTimes(2);
    const results = socket.sent.map((frame) => JSON.parse(frame) as { type: string; requestId?: string; payload?: { status?: string } })
      .filter((frame) => frame.type === 'approval.result');
    expect(results.filter((frame) => frame.requestId === 'bad').map((frame) => frame.payload?.status)).toEqual(Array(5).fill('rejected'));
  });
});
