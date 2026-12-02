import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { methods, type ClientConnection, type StopReason } from '@agentclientprotocol/sdk';
import type { KalioMcpBridgeActivity } from '../../common/kalio-mcp-bridge-context';
import { DevinAcpIdleTimeoutError, resolveDevinAcpIdleLimits, runGuardedDevinPrompt, type ActiveDevinTurn } from './devin-cli-acp.execution-guard';
import type { DevinAcpPromptInput } from './devin-cli-acp.host';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(acknowledgeCancel = true, limits = { idleMs: 300, toolMs: 5000, cancelSettleMs: 10, sessionNewMs: 100, nudgeMs: 90 }, overrides: Partial<DevinAcpPromptInput> = {}) {
  const replies: ReturnType<typeof deferred<{ stopReason: StopReason }>>[] = [];
  const request = vi.fn(() => { const reply = deferred<{ stopReason: StopReason }>(); replies.push(reply); return reply.promise; });
  const notify = vi.fn(async () => { if (acknowledgeCancel) replies.at(-1)?.resolve({ stopReason: 'cancelled' }); });
  const connection = { agent: { request, notify } } as unknown as ClientConnection;
  const session: { active?: ActiveDevinTurn; poisoned?: boolean } = {};
  let bridge!: KalioMcpBridgeActivity;
  const nudged = vi.fn();
  const input: DevinAcpPromptInput = { onText: vi.fn(), onThought: vi.fn(), onPermission: async () => 'accept',
    onTurnStart: observer => { bridge = observer!; }, onIdleNudge: nudged, ...overrides };
  const result = runGuardedDevinPrompt(connection, session, 'same-session', 'original prompt', input, undefined, limits)
    .catch((error: unknown) => error);
  const completed = () => session.active!.onToolActivity!({ toolCallId: 'native', status: 'completed' });
  return { session, request, notify, replies, result, input, nudged, completed, bridge: (callId: string, state: Parameters<KalioMcpBridgeActivity>[0]['state']) => bridge({ callId, state }) };
}

describe('Devin mid-turn idle continuation', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('cancels the stuck prompt, then nudges the same session once and accepts its answer', async () => {
    const f = fixture(); f.completed();
    await vi.advanceTimersByTimeAsync(89); expect(f.request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(methods.agent.session.cancel, { sessionId: 'same-session' });
    expect(f.request).toHaveBeenLastCalledWith(methods.agent.session.prompt, {
      sessionId: 'same-session', prompt: [{ type: 'text', text: 'Continue from the last tool result; if the task is done, reply with a short summary' }],
    }, undefined);
    expect(f.nudged).toHaveBeenCalledOnce();
    f.session.active!.onText('Tests passed'); f.replies[1]!.resolve({ stopReason: 'end_turn' });
    expect(await f.result).toBe('end_turn'); expect(f.session.poisoned).not.toBe(true); expect(vi.getTimerCount()).toBe(0);
  });

  it('does not renew the original silence deadline or send another nudge when the follow-up stays silent', async () => {
    const f = fixture(); f.completed();
    await vi.advanceTimersByTimeAsync(90); expect(f.request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(209); expect(f.session.active).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(f.request).toHaveBeenCalledTimes(2); expect(f.nudged).toHaveBeenCalledOnce();
    expect(f.session.active).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });

  it('does not nudge a turn without tool results', async () => {
    const f = fixture(); f.session.active!.onThought('Planning');
    await vi.advanceTimersByTimeAsync(299); expect(f.notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(f.request).toHaveBeenCalledOnce(); expect(f.nudged).not.toHaveBeenCalled();
  });

  it('uses the default 90s nudge before the 300s branch deadline despite a late ACP pending status', async () => {
    const f = fixture(true, { ...resolveDevinAcpIdleLimits({}), nudgeMs: 90_000 });
    f.bridge('bridge-result', 'started'); f.bridge('bridge-result', 'settled');
    f.session.active!.onToolActivity!({ toolCallId: 'stale-wrapper', status: 'in_progress', kind: 'execute' });
    await vi.advanceTimersByTimeAsync(90_000); expect(f.request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(209_999); expect(f.session.active).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError); expect(f.nudged).toHaveBeenCalledOnce();
  });

  it('pauses continuation while a bridge tool or human approval is outstanding', async () => {
    const f = fixture(); f.completed(); f.bridge('running', 'started'); f.bridge('running', 'waiting');
    await vi.advanceTimersByTimeAsync(10_000); expect(f.notify).not.toHaveBeenCalled();
    f.bridge('running', 'resolved');
    await vi.advanceTimersByTimeAsync(1000); expect(f.notify).not.toHaveBeenCalled();
    f.bridge('running', 'settled');
    await vi.advanceTimersByTimeAsync(90); expect(f.nudged).toHaveBeenCalledOnce();
    f.replies[1]!.resolve({ stopReason: 'end_turn' }); expect(await f.result).toBe('end_turn');
  });

  it('fails and poisons an unacknowledged cancel instead of overlapping prompts', async () => {
    const f = fixture(false); f.completed();
    await vi.advanceTimersByTimeAsync(101);
    expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(f.session.poisoned).toBe(true); expect(f.request).toHaveBeenCalledOnce();
    expect(f.session.active).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['rejects', 'hangs'] as const)('bounds a cancel notification that %s and poisons the unacknowledged session', async behavior => {
    const f = fixture(false); f.completed();
    if (behavior === 'rejects') f.notify.mockRejectedValueOnce(new Error('cancel transport failed'));
    else f.notify.mockImplementation(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(101);
    if (behavior === 'rejects') expect(await f.result).toMatchObject({ message: 'cancel transport failed' });
    else expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(f.session.poisoned).toBe(true); expect(f.request).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('poisons the session when cancel transport rejects after acknowledgement and continuation start', async () => {
    const f = fixture(); f.completed();
    let rejectNotify!: (reason: Error) => void;
    const notification = new Promise<void>((_resolve, reject) => { rejectNotify = reject; });
    f.notify.mockImplementationOnce(() => { f.replies[0]!.resolve({ stopReason: 'cancelled' }); return notification; });
    await vi.advanceTimersByTimeAsync(90); expect(f.request).toHaveBeenCalledTimes(2);
    rejectNotify(new Error('late cancel transport failed'));
    expect(await f.result).toMatchObject({ message: 'late cancel transport failed' });
    expect(f.session.poisoned).toBe(true); expect(f.session.active).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });

  it('caps cancellation acknowledgement at the original idle deadline', async () => {
    const f = fixture(false, { idleMs: 300, toolMs: 5000, cancelSettleMs: 5000, sessionNewMs: 100, nudgeMs: 90 }); f.completed();
    await vi.advanceTimersByTimeAsync(299); expect(f.session.active).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError); expect(f.session.poisoned).toBe(true);
    expect(f.request).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('does not send a continuation after Stop during cancellation acknowledgement', async () => {
    const controller = new AbortController();
    const f = fixture(false, undefined, { signal: controller.signal }); f.completed();
    await vi.advanceTimersByTimeAsync(90); controller.abort();
    await vi.advanceTimersByTimeAsync(11);
    expect(await f.result).toBe('cancelled'); expect(f.request).toHaveBeenCalledOnce();
    expect(f.session.poisoned).toBe(true); expect(f.session.active).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a late old-prompt permission wait instead of carrying it into the continuation', async () => {
    const decision = deferred<'accept'>();
    const f = fixture(false, undefined, { onPermission: () => decision.promise }); f.completed();
    await vi.advanceTimersByTimeAsync(90);
    const waiting = f.session.active!.onPermission({ sessionId: 'same-session', toolCall: { toolCallId: 'late' }, options: [] });
    f.replies[0]!.resolve({ stopReason: 'cancelled' });
    expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError); expect(await waiting).toBe('cancel');
    expect(f.request).toHaveBeenCalledOnce(); expect(f.session.active).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });

  it('restores a full silence window after a long native permission wait', async () => {
    const decision = deferred<'accept'>();
    const f = fixture(true, undefined, { onPermission: () => decision.promise }); f.completed();
    const waiting = f.session.active!.onPermission({ sessionId: 'same-session', toolCall: { toolCallId: 'permission' }, options: [] });
    await vi.advanceTimersByTimeAsync(10_000); expect(f.notify).not.toHaveBeenCalled();
    decision.resolve('accept'); await waiting;
    await vi.advanceTimersByTimeAsync(90); expect(f.request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(210); expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets real progress after a tool result re-arm the silence window', async () => {
    const f = fixture(); f.completed();
    await vi.advanceTimersByTimeAsync(80); f.session.active!.onText('Still checking');
    await vi.advanceTimersByTimeAsync(80); expect(f.notify).not.toHaveBeenCalled();
    f.replies[0]!.resolve({ stopReason: 'end_turn' }); expect(await f.result).toBe('end_turn');
  });

  it('resolves configurable nudge limits, with defaults for invalid input', () => {
    expect(resolveDevinAcpIdleLimits({ DEVIN_ACP_IDLE_NUDGE_MS: '12000' }).nudgeMs).toBe(12_000);
    expect(resolveDevinAcpIdleLimits({ DEVIN_ACP_IDLE_NUDGE_MS: 'bad' }).nudgeMs).toBe(90_000);
  });
});
