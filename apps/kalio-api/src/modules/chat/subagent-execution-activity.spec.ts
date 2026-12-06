import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSubagentActivityObserver } from './subagent-execution-activity';
import { createSubagentExecutionBudget } from './subagent-execution-budget';
import { createSubagentTrackingEmit } from './subagent-runtime.support';
import { ThinkingDeltaHandler } from './handlers/thinking-delta.handler';
import { TurnState } from './turn-state';

function fixture() {
  const noteActivity = vi.fn();
  return { noteActivity, observe: createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity }) };
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
describe('subagent meaningful activity', () => {
  it('fences native waits by session/turn, deduplicates, and releases overlapping scopes independently', async () => {
    vi.useFakeTimers(); const expired = vi.fn();
    const budget = createSubagentExecutionBudget({ timeoutMs: 300_000, mode: 'idle', signal: new AbortController().signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const begin = vi.fn(budget.beginManualToolWait);
    const observe = createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity, beginManualToolWait: begin });
    const event = (toolCallId: string, state: string, identity = { kalioSessionId: 'child', turnId: 'turn' }) =>
      observe('devin-cli-acp.native_tool_wait', { ...identity, toolCallId, state });
    event('wrong', 'started', { kalioSessionId: 'child', turnId: 'old' });
    event('wrong', 'started', { kalioSessionId: 'foreign', turnId: 'turn' });
    event('bad', 'waiting'); event('', 'started');
    expect(begin).not.toHaveBeenCalled();
    event('one', 'started'); event('one', 'started'); event('two', 'started');
    expect(begin).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(900_000); expect(expired).not.toHaveBeenCalled();
    event('one', 'settled'); event('one', 'settled'); event('one', 'started');
    await vi.advanceTimersByTimeAsync(900_000); expect(expired).not.toHaveBeenCalled();
    event('two', 'settled');
    await vi.advanceTimersByTimeAsync(299_999); expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(expired).toHaveBeenCalledOnce(); budget.dispose();
  });
  it.each(['thought', 'bridge-start', 'bridge-result'] as const)('renews idle time on provider %s before stream consumption', async kind => {
    vi.useFakeTimers(); const expired = vi.fn();
    const budget = createSubagentExecutionBudget({ timeoutMs: 300_000, mode: 'idle', signal: new AbortController().signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const observe = createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity });
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(240_000);
      observe(kind === 'thought' ? 'devin-cli-acp.thought' : 'devin-cli-acp.bridge', {
        kalioSessionId: 'child', turnId: 'turn',
        ...(kind === 'thought' ? { chunkId: String(i) } : { callId: String(i), state: kind === 'bridge-start' ? 'started' : 'settled' }),
      });
      expect(expired).not.toHaveBeenCalled();
    }
    await vi.advanceTimersByTimeAsync(299_999); expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(expired).toHaveBeenCalledOnce();
    budget.dispose();
  });
  it('keeps a thought-only stream alive through the real thinking handler', async () => {
    vi.useFakeTimers(); const expired = vi.fn();
    const budget = createSubagentExecutionBudget({ timeoutMs: 50, mode: 'idle', signal: new AbortController().signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const emit = createSubagentTrackingEmit({ runtimeKind: 'agent-flow-branch', childSessionId: 'child', turnId: 'turn',
      onChunk: vi.fn(), onActivity: createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity }) })!;
    const ctx = { sessionId: 'child', turnId: 'turn', messageId: 'm', abortSignal: new AbortController().signal, state: new TurnState(), emit };
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(40);
      await new ThinkingDeltaHandler().handle({ type: 'thinking_delta', delta: 'reasoning' }, ctx);
      expect(expired).not.toHaveBeenCalled();
    }
    await vi.advanceTimersByTimeAsync(50); expect(expired).toHaveBeenCalledOnce(); budget.dispose();
  });
  it('requires exact provider session/turn identity and deduplicates IDs without reading content', () => {
    const f = fixture();
    for (const [event, phase] of [
      ['devin-cli-acp.thought', { chunkId: 'thought' }],
      ['devin-cli-acp.bridge', { callId: 'bridge', state: 'settled' }],
    ] as const) {
      for (const identity of [{ kalioSessionId: 'other', turnId: 'turn' }, { kalioSessionId: 'child', turnId: 'old' }, { kalioSessionId: 'child' }]) {
        f.observe(event, { ...identity, ...phase });
      }
      expect(f.noteActivity).not.toHaveBeenCalled();
    }
    const data = { kalioSessionId: 'child', turnId: 'turn', callId: 'bridge', state: 'started',
      get args() { throw new Error('Must not read args'); }, get output() { throw new Error('Must not read output'); } };
    f.observe('devin-cli-acp.bridge', data); f.observe('devin-cli-acp.bridge', data);
    f.observe('devin-cli-acp.bridge', { callId: 'bridge', kalioSessionId: 'child', turnId: 'turn', state: 'settled' });
    const thought = { kalioSessionId: 'child', turnId: 'turn', chunkId: 'thought' };
    f.observe('devin-cli-acp.thought', thought); f.observe('devin-cli-acp.thought', thought);
    expect(f.noteActivity).toHaveBeenCalledTimes(3);
  });
  it.each(['session:status', 'agent:budget_progress', 'heartbeat', 'devin-cli-acp.turn.idle_nudge', 'devin-cli-acp.turn.started', 'devin-cli-acp.bridge'])('does not renew idle time for %s control traffic', async event => {
    vi.useFakeTimers(); const expired = vi.fn();
    const budget = createSubagentExecutionBudget({ timeoutMs: 50, mode: 'idle', signal: new AbortController().signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const observe = createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity });
    await vi.advanceTimersByTimeAsync(40);
    observe(event, { sessionId: 'child', kalioSessionId: 'child', turnId: 'turn', callId: 'bridge', state: 'waiting', delta: 'heartbeat' });
    await vi.advanceTimersByTimeAsync(10); expect(expired).toHaveBeenCalledOnce(); budget.dispose();
  });
  it.each(['devin-cli-acp.thought', 'devin-cli-acp.bridge'] as const)('does not renew idle time for %s from another turn', async event => {
    vi.useFakeTimers(); const expired = vi.fn();
    const budget = createSubagentExecutionBudget({ timeoutMs: 50, mode: 'idle', signal: new AbortController().signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const observe = createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity });
    await vi.advanceTimersByTimeAsync(40);
    observe(event, { kalioSessionId: 'child', turnId: 'old', chunkId: 'thought', callId: 'bridge', state: 'settled' });
    await vi.advanceTimersByTimeAsync(10); expect(expired).toHaveBeenCalledOnce(); budget.dispose();
  });
  it('rejects malformed provider identities and approval-only bridge phases', () => {
    const f = fixture();
    for (const id of ['', 'x'.repeat(1025), 1, null, {}]) {
      f.observe('devin-cli-acp.thought', { kalioSessionId: 'child', turnId: 'turn', chunkId: id });
      f.observe('devin-cli-acp.bridge', { kalioSessionId: 'child', turnId: 'turn', callId: id, state: 'settled' });
    }
    for (const state of ['waiting', 'resolved', 'running', undefined]) {
      f.observe('devin-cli-acp.bridge', { kalioSessionId: 'child', turnId: 'turn', callId: 'bridge', state });
    }
    expect(f.noteActivity).not.toHaveBeenCalled();
  });
  it('counts native tool lifecycle changes once, not repeated running notifications', () => {
    const f = fixture(); const data = { kalioSessionId: 'child', turnId: 'turn', toolCallId: 'native' };
    for (const toolStatus of ['pending', 'pending', 'in_progress', 'in_progress', 'completed', 'completed']) {
      f.observe('devin-cli-acp.tool', { ...data, toolStatus });
    }
    f.observe('devin-cli-acp.tool', { ...data, title: 'Still running' });
    f.observe('devin-cli-acp.tool', { ...data, toolStatus: 'unknown' });
    f.observe('devin-cli-acp.tool', { ...data, turnId: 'stale', toolStatus: 'failed' });
    f.observe('devin-cli-acp.tool', { ...data, kalioSessionId: 'other', toolStatus: 'failed' });
    f.observe('devin-cli-acp.tool', { ...data, turnId: undefined, toolStatus: 'failed' });
    expect(f.noteActivity).toHaveBeenCalledTimes(3);
  });
  it('expires after native progress stops and never revives an aborted execution', async () => {
    vi.useFakeTimers(); const controller = new AbortController(); const expired = vi.fn();
    const budget = createSubagentExecutionBudget({ timeoutMs: 50, mode: 'idle', signal: controller.signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const observe = createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity });
    const data = { kalioSessionId: 'child', turnId: 'turn', toolCallId: 'native', toolStatus: 'in_progress' };
    await vi.advanceTimersByTimeAsync(40); observe('devin-cli-acp.tool', data);
    await vi.advanceTimersByTimeAsync(40); observe('devin-cli-acp.tool', data);
    await vi.advanceTimersByTimeAsync(10); expect(expired).toHaveBeenCalledOnce();
    controller.abort(); observe('devin-cli-acp.tool', { ...data, toolStatus: 'completed' });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('counts nonempty text and thought deltas, including legitimately repeated tokens', () => {
    const f = fixture();
    f.observe('chat:chunk', { sessionId: 'child', delta: 'work', thinking: true });
    f.observe('chat:chunk', { sessionId: 'child', delta: 'work' });
    f.observe('chat:chunk', { sessionId: 'child', delta: '' });
    expect(f.noteActivity).toHaveBeenCalledTimes(2);
  });
  it('deduplicates tool lifecycle notifications by phase and call identity', () => {
    const f = fixture(); const start = { sessionId: 'child', turnId: 'turn', callId: 'a', toolName: 'read', args: {} };
    f.observe('tool:start', start); f.observe('tool:start', start);
    f.observe('tool:result', { ...start, status: 'success' }); f.observe('tool:result', { ...start, status: 'success' });
    f.observe('tool:result', { ...start, callId: 'b', status: 'error' });
    expect(f.noteActivity).toHaveBeenCalledTimes(3);
  });
  it('counts increasing argument bytes, not repeated progress counters', () => {
    const f = fixture(); const data = { sessionId: 'child', toolName: 'write', totalChars: 10 };
    f.observe('tool:arg_progress', data); f.observe('tool:arg_progress', data);
    f.observe('tool:arg_progress', { ...data, totalChars: 9 });
    f.observe('tool:arg_progress', { ...data, totalChars: 20 });
    f.observe('tool:start', { ...data, callId: 'a', args: {} });
    f.observe('tool:arg_progress', data);
    expect(f.noteActivity).toHaveBeenCalledTimes(4);
  });
  it('ignores status heartbeats, budget events and foreign session or turn data', () => {
    const f = fixture();
    for (const event of ['agent:start', 'agent:budget_progress', 'session:status', 'runtime:event']) {
      f.observe(event, { sessionId: 'child', delta: 'heartbeat', status: 'running' });
    }
    f.observe('chat:chunk', { sessionId: 'other', delta: 'text' });
    f.observe('chat:chunk', { sessionId: 'child', turnId: 'old', delta: 'text' });
    expect(f.noteActivity).not.toHaveBeenCalled();
  });
  it('tracks progress even without a UI emitter and does not pause silent tool awaits', async () => {
    vi.useFakeTimers(); const controller = new AbortController(); const expired = vi.fn();
    const budget = createSubagentExecutionBudget({ timeoutMs: 50, mode: 'idle', signal: controller.signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const observer = createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity });
    const emit = createSubagentTrackingEmit({ runtimeKind: 'agent-flow-branch', childSessionId: 'child', turnId: 'turn',
      onChunk: vi.fn(), onActivity: observer });
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(40);
      emit?.('chat:chunk', { sessionId: 'child', messageId: 'm', delta: 'progress', done: false });
      expect(expired).not.toHaveBeenCalled();
    }
    emit?.('tool:start', { sessionId: 'child', callId: 'a', toolName: 'read', args: {} });
    await vi.advanceTimersByTimeAsync(50); expect(expired).toHaveBeenCalledOnce();
    budget.dispose();
  });
});
