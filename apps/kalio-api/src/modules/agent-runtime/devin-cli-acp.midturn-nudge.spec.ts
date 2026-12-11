import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { methods, type ClientConnection, type StopReason } from '@agentclientprotocol/sdk';
import type { KalioMcpBridgeActivity } from '../../common/kalio-mcp-bridge-context';
import { DevinAcpIdleTimeoutError, resolveDevinAcpIdleLimits, runGuardedDevinPrompt, type ActiveDevinTurn, type DevinAcpIdleLimits } from './devin-cli-acp.execution-guard';
import type { DevinAcpPromptInput } from './devin-cli-acp.host';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(acknowledgeCancel = true, limits: DevinAcpIdleLimits = { idleMs: 300, toolMs: 5000, cancelSettleMs: 10, sessionNewMs: 100, nudgeMs: 90 }, overrides: Partial<DevinAcpPromptInput> = {}) {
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

  it.each([
    { toolCallId: 'bridge-result' },
    { toolCallId: 'wrapper', title: 'Calling terminal_spawn from kalio-runtime', kind: 'execute' },
    { toolCallId: 'wrapper', kind: 'kalio-mcp-bridge' },
    { toolCallId: 'wrapper', name: 'mcp_call_tool', rawInput: { server: 'kalio-runtime', tool: 'terminal_spawn' } },
  ])('settles a bridge wrapper without ACP completion: %j', async wrapper => {
    const f = fixture(true, resolveDevinAcpIdleLimits({}));
    f.session.active!.onToolActivity!({ ...wrapper, status: 'in_progress' });
    f.bridge('bridge-result', 'started'); f.bridge('bridge-result', 'settled');
    // Providers can repeat the stale status, or omit all metadata on later updates.
    f.session.active!.onToolActivity!({ toolCallId: wrapper.toolCallId, status: 'in_progress' });
    await vi.advanceTimersByTimeAsync(149_999);
    expect(f.nudged).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.nudged).toHaveBeenCalledOnce(); expect(f.request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(149_999); expect(f.session.active).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toMatchObject({ idleMs: 300_000, toolInProgress: false });
    expect(f.nudged).toHaveBeenCalledOnce(); expect(f.session.active).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['read', 'execute'])('keeps the tool deadline for a native %s tool overlapping a settled bridge wrapper', async kind => {
    const f = fixture(true, { ...resolveDevinAcpIdleLimits({}), nudgeMs: 90_000 });
    f.session.active!.onToolActivity!({ toolCallId: 'wrapper', status: 'in_progress', title: 'Calling terminal_spawn from kalio-runtime' });
    f.bridge('bridge-result', 'started');
    f.session.active!.onToolActivity!({ toolCallId: 'running', status: 'in_progress', kind });
    f.bridge('bridge-result', 'settled');
    await vi.advanceTimersByTimeAsync(1_799_999);
    expect(f.session.active).toBeDefined(); expect(f.nudged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toMatchObject({ toolInProgress: true, idleMs: 1_800_000 });
    expect(f.request).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for all overlapping bridge calls before settling uncorrelated wrappers', async () => {
    const f = fixture();
    f.session.active!.onToolActivity!({ toolCallId: 'wrapper', status: 'in_progress', title: 'Calling fs_list from kalio-runtime' });
    f.bridge('first', 'started'); f.bridge('second', 'started');
    f.bridge('first', 'settled'); f.bridge('second', 'resolved');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.nudged).not.toHaveBeenCalled(); expect(f.session.active).toBeDefined();
    f.bridge('second', 'settled');
    await vi.advanceTimersByTimeAsync(90); expect(f.nudged).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(210);
    expect(await f.result).toMatchObject({ idleMs: 300, toolInProgress: false });
    expect(vi.getTimerCount()).toBe(0);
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

  it('waits the full idle budget before poisoning an unacknowledged cancel', async () => {
    const f = fixture(false); f.completed();
    await vi.advanceTimersByTimeAsync(299);
    expect(f.session.active).toBeDefined(); expect(f.session.poisoned).not.toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(f.session.poisoned).toBe(true); expect(f.request).toHaveBeenCalledOnce();
    expect(f.session.active).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });

  it('reports the full real silence when the QA 90s nudge receives no cancel acknowledgement', async () => {
    const f = fixture(false, { ...resolveDevinAcpIdleLimits({}), nudgeMs: 90_000 }); f.completed();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(f.session.active).toBeDefined(); expect(f.session.poisoned).not.toBe(true);
    await vi.advanceTimersByTimeAsync(199_999); expect(f.session.active).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toMatchObject({ idleMs: 300_000, message: expect.stringContaining('no update for 300s') });
    expect(f.nudged).toHaveBeenCalledOnce(); expect(f.session.poisoned).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('re-arms after approval and every update even after the one nudge has been sent', async () => {
    const decision = deferred<'decline'>();
    const f = fixture(true, resolveDevinAcpIdleLimits({}), { onPermission: () => decision.promise }); f.completed();
    await vi.advanceTimersByTimeAsync(150_000); expect(f.nudged).toHaveBeenCalledOnce();
    const waiting = f.session.active!.onPermission({ sessionId: 'same-session', toolCall: { toolCallId: 'approval' }, options: [] });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.notify).toHaveBeenCalledOnce();
    decision.resolve('decline'); await waiting;
    for (const update of [() => f.session.active!.onText('progress'), () => f.session.active!.onThought('checking'), () => f.session.active!.onActivity!('plan')]) {
      await vi.advanceTimersByTimeAsync(200_000); update();
    }
    await vi.advanceTimersByTimeAsync(299_999); expect(f.session.active).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toMatchObject({ idleMs: 300_000, message: expect.stringContaining('no update for 300s') });
    expect(f.nudged).toHaveBeenCalledOnce(); expect(f.request).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('replays the QA approval/result/in-progress timeline without a stale 300s timeout or nudge', async () => {
    vi.setSystemTime(new Date('2026-12-06T09:14:49.000Z'));
    const decision = deferred<'decline'>();
    const f = fixture(true, resolveDevinAcpIdleLimits({}), { onPermission: () => decision.promise });
    const waiting = f.session.active!.onPermission({ sessionId: 'same-session', toolCall: { toolCallId: 'read' }, options: [] });
    await vi.advanceTimersByTimeAsync(121_000);
    decision.resolve('decline'); await waiting;
    f.bridge('read-result', 'started'); f.bridge('read-result', 'settled');
    await vi.advanceTimersByTimeAsync(79_487);
    f.session.active!.onToolActivity!({ toolCallId: 'running', status: 'in_progress' });
    await vi.advanceTimersByTimeAsync(99_513);
    expect(new Date().toISOString()).toBe('2026-12-06T09:19:49.000Z');
    expect(f.session.active).toBeDefined(); expect(f.notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_700_486);
    expect(f.session.active).toBeDefined(); expect(f.nudged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toMatchObject({ idleMs: 1_800_000, toolInProgress: true,
      lastUpdate: { kind: 'tool_call:in_progress', at: '2026-12-06T09:18:09.487Z' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['completed', 'failed'])('waits for the matching tool %s before allowing a nudge', async status => {
    const f = fixture(); f.completed();
    f.session.active!.onToolActivity!({ toolCallId: 'running', status: 'in_progress' });
    f.session.active!.onToolActivity!({ toolCallId: 'other', status });
    f.session.active!.onToolActivity!({ toolCallId: 'running', title: 'partial update without status' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.nudged).not.toHaveBeenCalled(); expect(f.session.active).toBeDefined();
    f.session.active!.onToolActivity!({ toolCallId: 'running', status });
    await vi.advanceTimersByTimeAsync(90); expect(f.nudged).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(210);
    expect(await f.result).toMatchObject({ idleMs: 300, toolInProgress: false });
    expect(f.request).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['rejects', 'hangs'] as const)('bounds a cancel notification that %s and poisons the unacknowledged session', async behavior => {
    const f = fixture(false); f.completed();
    if (behavior === 'rejects') f.notify.mockRejectedValueOnce(new Error('cancel transport failed'));
    else f.notify.mockImplementation(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(behavior === 'rejects' ? 101 : 300);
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

  it('treats a late permission request as progress and never sends a continuation', async () => {
    const decision = deferred<'accept'>();
    const f = fixture(false, undefined, { onPermission: () => decision.promise }); f.completed();
    await vi.advanceTimersByTimeAsync(90);
    const waiting = f.session.active!.onPermission({ sessionId: 'same-session', toolCall: { toolCallId: 'late' }, options: [] });
    decision.resolve('accept'); expect(await waiting).toBe('accept');
    f.replies[0]!.resolve({ stopReason: 'cancelled' });
    expect(await f.result).toBe('cancelled');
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
    expect(resolveDevinAcpIdleLimits({ DEVIN_ACP_IDLE_NUDGE_MS: 'bad' }).nudgeMs).toBe(150_000);
  });

  it.each(['text', 'thought', 'plan', 'tool', 'bridge'])('keeps the original prompt alive after a %s update during unacknowledged cancellation', async kind => {
    const f = fixture(false); f.completed();
    await vi.advanceTimersByTimeAsync(110);
    expect(f.session.active).toBeDefined();
    if (kind === 'text') f.session.active!.onText('Still working');
    if (kind === 'thought') f.session.active!.onThought('Still thinking');
    if (kind === 'plan') f.session.active!.onActivity!('plan');
    if (kind === 'tool') f.completed();
    if (kind === 'bridge') f.bridge('result', 'settled');
    await vi.advanceTimersByTimeAsync(299);
    expect(f.session.active).toBeDefined(); expect(f.session.poisoned).not.toBe(true);
    expect(f.request).toHaveBeenCalledOnce(); expect(f.nudged).toHaveBeenCalledOnce();
    f.replies[0]!.resolve({ stopReason: 'end_turn' });
    expect(await f.result).toBe('end_turn'); expect(vi.getTimerCount()).toBe(0);
  });

  it('does not continue on a late cancellation acknowledgement after real ACP progress', async () => {
    const f = fixture(false); f.completed();
    await vi.advanceTimersByTimeAsync(95); f.session.active!.onThought('Still thinking');
    f.replies[0]!.resolve({ stopReason: 'cancelled' });
    expect(await f.result).toBe('cancelled'); expect(f.request).toHaveBeenCalledOnce();
    expect(f.session.poisoned).not.toBe(true); expect(vi.getTimerCount()).toBe(0);
  });

  it('still continues after acknowledgement later than the cleanup window with no ACP progress', async () => {
    const f = fixture(false); f.completed();
    await vi.advanceTimersByTimeAsync(120);
    f.replies[0]!.resolve({ stopReason: 'cancelled' });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.request).toHaveBeenCalledTimes(2);
    f.replies[1]!.resolve({ stopReason: 'end_turn' });
    expect(await f.result).toBe('end_turn'); expect(f.session.poisoned).not.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the renewed full idle budget after ACP progress during cancellation', async () => {
    const f = fixture(false); f.completed();
    await vi.advanceTimersByTimeAsync(110); f.session.active!.onThought('Still thinking');
    await vi.advanceTimersByTimeAsync(299); expect(f.session.active).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toMatchObject({ idleMs: 300, lastUpdate: { kind: 'agent_thought_chunk' } });
    expect(f.session.poisoned).toBe(true); expect(f.request).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it.each([{ idleMs: 200, nudgeMs: undefined, expected: 100 }, { idleMs: 1_000_000, nudgeMs: 500_000, expected: 240_000 }])(
    'caps nudge at half idle or 240s: %j', async ({ idleMs, nudgeMs, expected }) => {
      const f = fixture(true, { idleMs, toolMs: 5000, cancelSettleMs: 10, sessionNewMs: 100, nudgeMs }); f.completed();
      await vi.advanceTimersByTimeAsync(expected - 1); expect(f.nudged).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1); expect(f.nudged).toHaveBeenCalledOnce();
      f.replies[1]!.resolve({ stopReason: 'end_turn' }); expect(await f.result).toBe('end_turn');
      expect(vi.getTimerCount()).toBe(0);
    });
});
