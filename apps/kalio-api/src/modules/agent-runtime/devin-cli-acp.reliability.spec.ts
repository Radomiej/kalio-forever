import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { methods, type ClientConnection, type SessionConfigOption } from '@agentclientprotocol/sdk';
import { DevinAcpHost, type DevinAcpPromptInput } from './devin-cli-acp.host';
import { runGuardedDevinPrompt, type ActiveDevinTurn } from './devin-cli-acp.execution-guard';

const configOptions = (currentValue = 'swe-2'): SessionConfigOption[] => [{ id: 'model', name: 'Model', category: 'model', type: 'select',
  currentValue, options: [{ value: 'swe-2', name: 'SWE-2' }] }];
const input = (): DevinAcpPromptInput => ({ onText: vi.fn(), onThought: vi.fn(), onPermission: async () => 'accept' });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function peer() {
  let count = 0;
  const request = vi.fn(async (method: string) => {
    if (method === methods.agent.session.new) return { sessionId: `acp-${++count}`, configOptions: configOptions() };
    return { stopReason: 'end_turn', configOptions: configOptions() };
  });
  const host = new DevinAcpHost('swe-2');
  const internals = host as unknown as { connection: ClientConnection; processEpoch: string;
    lifecycle: { dispose(): Promise<void> }; handleSessionUpdate(update: unknown): void };
  internals.connection = { signal: new AbortController().signal, agent: { request, notify: vi.fn(async () => undefined) } } as unknown as ClientConnection;
  internals.processEpoch = 'epoch';
  const dispose = vi.spyOn(internals.lifecycle, 'dispose').mockResolvedValue(undefined);
  return { host, request, dispose, update: (sessionId: string) => internals.handleSessionUpdate({ sessionId,
    update: { sessionUpdate: 'config_option_update', configOptions: configOptions() } }) };
}

describe('Devin bounded recovery', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('rejects a silent third prompt quickly instead of using the five-minute idle budget', async () => {
    vi.stubEnv('DEVIN_ACP_FIRST_UPDATE_TIMEOUT_MS', '100');
    vi.stubEnv('DEVIN_ACP_CANCEL_SETTLE_MS', '0');
    const f = peer();
    const session = await f.host.ensureSession(resolve('ws'));
    await f.host.prompt(session.sessionId, 'one', input());
    await f.host.prompt(session.sessionId, 'two', input());
    f.request.mockImplementationOnce(() => new Promise(() => undefined));
    const result = f.host.prompt(session.sessionId, 'revisit', input()).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(101);
    expect(await Promise.race([result, Promise.resolve('still waiting')])).toMatchObject({ retryable: true });
    expect((await result as Error).message).toContain('DEVIN_ACP_FIRST_UPDATE_TIMEOUT');
  });

  it('bounds model binding and ignores a late reply instead of publishing a stale session', async () => {
    vi.stubEnv('DEVIN_ACP_REQUEST_TIMEOUT_MS', '100');
    const f = peer(); const late = deferred<unknown>();
    f.request.mockResolvedValueOnce({ sessionId: 'late', configOptions: configOptions('other') });
    f.request.mockImplementationOnce(() => late.promise as ReturnType<typeof f.request>);
    const result = f.host.ensureSession(resolve('ws')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(101);
    expect(await Promise.race([result, Promise.resolve('still waiting')])).toMatchObject({ retryable: true, phase: 'model-bind' });
    late.resolve({ configOptions: configOptions() });
    await vi.advanceTimersByTimeAsync(0);
    await expect(f.host.prompt('late', 'must not run', input())).rejects.toThrow('not registered');
    expect(f.dispose).toHaveBeenCalledOnce();
  });

  it('Stop interrupts session/new even when the ACP peer ignores cancellation', async () => {
    const f = peer(); const controller = new AbortController(); const late = deferred<unknown>();
    f.request.mockImplementationOnce(() => late.promise as ReturnType<typeof f.request>);
    const result = f.host.ensureSession(resolve('ws'), undefined, [], undefined, controller.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0); controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([result, Promise.resolve('still waiting')])).toBeInstanceOf(Error);
    late.resolve({ sessionId: 'late', configOptions: configOptions() });
    await vi.advanceTimersByTimeAsync(0);
    await expect(f.host.prompt('late', 'must not run', input())).rejects.toThrow('not registered');
  });

  it('does not release an active predecessor when a queued prompt times out', async () => {
    vi.stubEnv('DEVIN_ACP_REQUEST_TIMEOUT_MS', '100');
    const f = peer(); const old = deferred<unknown>();
    const session = await f.host.ensureSession(resolve('ws'));
    f.request.mockImplementationOnce(() => old.promise as ReturnType<typeof f.request>);
    const first = f.host.prompt(session.sessionId, 'active', input());
    await vi.advanceTimersByTimeAsync(0);
    const queued = f.host.prompt(session.sessionId, 'queued', input()).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(101);
    expect(await queued).toMatchObject({ phase: 'queue' });
    const third = f.host.prompt(session.sessionId, 'third', input());
    await vi.advanceTimersByTimeAsync(0);
    expect(f.request.mock.calls.filter(([method]) => method === methods.agent.session.prompt)).toHaveLength(1);
    old.resolve({ stopReason: 'end_turn' }); await first; await third;
    expect(f.request.mock.calls.filter(([method]) => method === methods.agent.session.prompt)).toHaveLength(2);
  });

  it.each(['resume', 'load'] as const)('bounds session/%s and ignores its late response', async method => {
    vi.stubEnv('DEVIN_ACP_REQUEST_TIMEOUT_MS', '100');
    const f = peer(); const late = deferred<unknown>();
    (f.host as unknown as { capabilities: unknown }).capabilities = method === 'resume'
      ? { sessionCapabilities: { resume: {} } } : { loadSession: true };
    f.request.mockImplementationOnce(() => late.promise as ReturnType<typeof f.request>);
    const result = f.host.ensureSession(resolve('ws'), 'persisted').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(101);
    expect(await result).toMatchObject({ phase: `session/${method}`, retryable: true });
    late.resolve({ configOptions: configOptions() }); await vi.advanceTimersByTimeAsync(0);
    expect(f.request).toHaveBeenCalledOnce();
    await expect(f.host.prompt('persisted', 'must not run', input())).rejects.toThrow('not registered');
  });

  it('rejects a parallel acquisition when another request invalidated its host', async () => {
    vi.stubEnv('DEVIN_ACP_SESSION_NEW_TIMEOUT_MS', '100');
    const f = peer(); const first = deferred<unknown>(); const second = deferred<unknown>();
    f.request.mockImplementationOnce(() => first.promise as ReturnType<typeof f.request>);
    f.request.mockImplementationOnce(() => second.promise as ReturnType<typeof f.request>);
    const a = f.host.ensureSession(resolve('ws')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(50);
    const b = f.host.ensureSession(resolve('ws')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(51); expect(await a).toMatchObject({ phase: 'session/new' });
    second.resolve({ sessionId: 'stale', configOptions: configOptions() }); await vi.advanceTimersByTimeAsync(0);
    expect((await b as Error).message).toContain('DEVIN_ACP_STALE_ATTEMPT');
    await expect(f.host.prompt('stale', 'must not run', input())).rejects.toThrow('not registered');
  });

  it('does not restart a shared host while another session is active', async () => {
    const f = peer(); const reply = deferred<unknown>();
    const session = await f.host.ensureSession(resolve('ws'));
    f.request.mockImplementationOnce(() => reply.promise as ReturnType<typeof f.request>);
    const running = f.host.prompt(session.sessionId, 'active', input()); await vi.advanceTimersByTimeAsync(0);
    await expect(f.host.restartSession(resolve('ws'), [])).rejects.toThrow('another active turn');
    expect(f.dispose).not.toHaveBeenCalled(); reply.resolve({ stopReason: 'end_turn' }); await running;
  });

  it('matching config updates prove liveness without hiding model drift', async () => {
    vi.stubEnv('DEVIN_ACP_IDLE_TIMEOUT_MS', '100');
    const f = peer(); const reply = deferred<unknown>(); const session = await f.host.ensureSession(resolve('ws'));
    f.request.mockImplementationOnce(() => reply.promise as ReturnType<typeof f.request>);
    const running = f.host.prompt(session.sessionId, 'active', input()); await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(80); f.update(session.sessionId); }
    reply.resolve({ stopReason: 'end_turn' }); await expect(running).resolves.toBe('end_turn');
  });

  it('a stale phase timer cannot invalidate a replacement host generation', async () => {
    vi.stubEnv('DEVIN_ACP_SESSION_NEW_TIMEOUT_MS', '100');
    const f = peer(); f.request.mockImplementationOnce(() => new Promise(() => undefined));
    const result = f.host.ensureSession(resolve('ws')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    const host = f.host as unknown as { generation: number; status: string };
    host.generation += 1; host.status = 'online';
    const generation = host.generation;
    await vi.advanceTimersByTimeAsync(101); expect(await result).toMatchObject({ phase: 'session/new' });
    expect(host.generation).toBe(generation); expect(host.status).toBe('online'); expect(f.dispose).not.toHaveBeenCalled();
  });

  it('rechecks poisoning when a revisit queued during Stop drains behind an unresponsive prompt', async () => {
    vi.stubEnv('DEVIN_ACP_CANCEL_SETTLE_MS', '100');
    const f = peer(); const controller = new AbortController(); const session = await f.host.ensureSession(resolve('ws'));
    f.request.mockImplementationOnce(() => new Promise(() => undefined));
    const first = f.host.prompt(session.sessionId, 'active', { ...input(), signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0); controller.abort();
    const revisit = f.host.ensureSession(resolve('ws'), session.sessionId);
    await vi.advanceTimersByTimeAsync(101); await expect(first).resolves.toBe('cancelled');
    expect((await revisit).sessionId).toBe('acp-2');
    await expect(f.host.prompt(session.sessionId, 'must not run', input())).rejects.toThrow('not registered');
  });
});

describe('Devin bridge approval watchdog', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('pauses both budgets for concurrent bridge approvals, then re-arms; stale events cannot re-arm a finished turn', async () => {
    const reply = deferred<{ stopReason: 'end_turn' }>();
    const connection = { agent: { request: () => reply.promise, notify: vi.fn(async () => undefined) } } as unknown as ClientConnection;
    const session: { active?: ActiveDevinTurn } = {};
    let observer: Parameters<NonNullable<DevinAcpPromptInput['onTurnStart']>>[0];
    const turn = runGuardedDevinPrompt(connection, session, 'acp', 'prompt', { ...input(),
      onTurnStart: value => { observer = value; } }, undefined,
    { idleMs: 100, toolMs: 200, cancelSettleMs: 0, sessionNewMs: 100 });
    const result = turn.catch((error: unknown) => error);
    expect(observer).toBeTypeOf('function');
    observer!({ callId: 'a', state: 'started' }); observer!({ callId: 'a', state: 'waiting' });
    observer!({ callId: 'b', state: 'started' }); observer!({ callId: 'b', state: 'waiting' });
    await vi.advanceTimersByTimeAsync(1000);
    observer!({ callId: 'a', state: 'settled' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.active).toBeDefined();
    observer!({ callId: 'b', state: 'resolved' }); observer!({ callId: 'b', state: 'settled' });
    reply.resolve({ stopReason: 'end_turn' }); await result;
    observer!({ callId: 'b', state: 'resolved' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('late native permission resolution cannot cancel a later turn on the same ACP session', async () => {
    const reply = deferred<{ stopReason: 'end_turn' }>(); const next = deferred<{ stopReason: 'end_turn' }>(); const decision = deferred<'accept'>();
    const notify = vi.fn(async () => undefined);
    const connection = { agent: { request: () => reply.promise, notify } } as unknown as ClientConnection;
    const session: { active?: ActiveDevinTurn } = {};
    const turn = runGuardedDevinPrompt(connection, session, 'acp', 'one', { ...input(), onPermission: () => decision.promise },
      undefined, { idleMs: 100, toolMs: 200, cancelSettleMs: 0, sessionNewMs: 100 });
    const permission = session.active!.onPermission({ sessionId: 'acp', toolCall: { toolCallId: 'p' }, options: [] });
    reply.resolve({ stopReason: 'end_turn' }); await turn;
    expect(await permission).toBe('cancel');
    const later = runGuardedDevinPrompt({ agent: { request: () => next.promise, notify } } as unknown as ClientConnection,
      session, 'acp', 'later', input(), undefined, { idleMs: 2000, toolMs: 3000, cancelSettleMs: 0, sessionNewMs: 100 });
    decision.resolve('accept'); await vi.advanceTimersByTimeAsync(1000);
    expect(notify).not.toHaveBeenCalled(); expect(session.active).toBeDefined();
    next.resolve({ stopReason: 'end_turn' }); await later; expect(vi.getTimerCount()).toBe(0);
  });

  it('Stop releases a nonresponsive prompt and pending native permission without relying on SDK cancellation', async () => {
    const controller = new AbortController(); const decision = deferred<'accept'>();
    const connection = { agent: { request: () => new Promise(() => undefined), notify: vi.fn(async () => undefined) } } as unknown as ClientConnection;
    const session: { active?: ActiveDevinTurn; poisoned?: boolean } = {};
    const turn = runGuardedDevinPrompt(connection, session, 'acp', 'one', { ...input(), signal: controller.signal,
      onPermission: () => decision.promise }, undefined, { idleMs: 100, toolMs: 200, cancelSettleMs: 0, sessionNewMs: 100 });
    const permission = session.active!.onPermission({ sessionId: 'acp', toolCall: { toolCallId: 'p' }, options: [] });
    controller.abort();
    await expect(turn).resolves.toBe('cancelled'); await expect(permission).resolves.toBe('cancel');
    expect(session.poisoned).toBe(true); expect(session.active).toBeUndefined();
    decision.resolve('accept'); await vi.advanceTimersByTimeAsync(1000); expect(vi.getTimerCount()).toBe(0);
  });

  it('re-arms the watchdog after bridge approval resolution even without an ACP tool status', async () => {
    const connection = { agent: { request: () => new Promise(() => undefined), notify: vi.fn(async () => undefined) } } as unknown as ClientConnection;
    const session: { active?: ActiveDevinTurn } = {};
    let observer: Parameters<NonNullable<DevinAcpPromptInput['onTurnStart']>>[0];
    const result = runGuardedDevinPrompt(connection, session, 'acp', 'one', { ...input(), onTurnStart: value => { observer = value; } },
      undefined, { idleMs: 100, toolMs: 200, cancelSettleMs: 0, sessionNewMs: 100 }).catch((error: unknown) => error);
    observer!({ callId: 'a', state: 'started' }); observer!({ callId: 'a', state: 'waiting' });
    await vi.advanceTimersByTimeAsync(1000); expect(session.active).toBeDefined();
    observer!({ callId: 'a', state: 'resolved' });
    await vi.advanceTimersByTimeAsync(201);
    expect(await result).toMatchObject({ code: 'LLM_TIMEOUT', toolInProgress: true });
  });
});
