import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientConnection, StopReason } from '@agentclientprotocol/sdk';
import type { KalioMcpBridgeActivity } from '../../common/kalio-mcp-bridge-context';
import { runGuardedDevinPrompt, type ActiveDevinTurn } from './devin-cli-acp.execution-guard';
import { createSubagentExecutionBudget } from '../chat/subagent-execution-budget';
import { createSubagentActivityObserver } from '../chat/subagent-execution-activity';

function fixture(ack = true, outer = true) {
  const controller = new AbortController();
  const expired = vi.fn((error: Error) => controller.abort(error));
  const budget = createSubagentExecutionBudget({ timeoutMs: 300_000, mode: 'idle', signal: controller.signal,
    isCurrent: () => true, onExpired: expired });
  const observe = createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity,
    beginManualToolWait: budget.beginManualToolWait });
  if (outer) budget.start();
  let reply!: (value: { stopReason: StopReason }) => void;
  const request = vi.fn(() => new Promise<{ stopReason: StopReason }>(resolve => { reply = resolve; }));
  const notify = vi.fn(async () => { if (ack) reply({ stopReason: 'cancelled' }); });
  const session: { active?: ActiveDevinTurn; poisoned?: boolean } = {};
  let bridge!: KalioMcpBridgeActivity;
  const nudged = vi.fn();
  const result = runGuardedDevinPrompt({ agent: { request, notify } } as unknown as ClientConnection,
    session, 'acp', 'private prompt', {
      signal: controller.signal, onText: vi.fn(), onThought: vi.fn(), onPermission: async () => 'accept',
      onIdleNudge: nudged, onTurnStart: observer => { bridge = observer!; },
      onNativeToolWait: (toolCallId: string, state: 'started' | 'settled') => observe('devin-cli-acp.native_tool_wait', {
        kalioSessionId: 'child', turnId: 'turn', toolCallId, state,
      }),
    }, undefined, { idleMs: 300_000, toolMs: 1_800_000, nudgeMs: 150_000, cancelSettleMs: 0, sessionNewMs: 1000 })
    .catch((error: unknown) => error);
  return { session, expired, budget, observe, result, nudged, request, controller,
    tool: (id: string, detail: Partial<Parameters<NonNullable<ActiveDevinTurn['onToolActivity']>>[0]> = {}) =>
      session.active!.onToolActivity!({ toolCallId: id, status: 'in_progress', ...detail }),
    bridge: (id: string, state: 'started' | 'settled', toolName = 'fs_read') => {
      const event = { callId: id, state, toolName }; bridge(event);
      observe('devin-cli-acp.bridge', { kalioSessionId: 'child', turnId: 'turn', callId: id, state });
    },
  };
}

describe('parallel bridge and native watchdog agreement', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it.each(['wrappers-first', 'bridge-first', 'late-metadata'] as const)('nudges after five parallel bridge calls: %s', async order => {
    const f = fixture(false, false);
    const wrapper = (i: number) => f.tool(`wrapper-${i}`, { title: 'Calling fs_read from kalio-runtime', kind: 'read' });
    if (order === 'wrappers-first') for (let i = 0; i < 5; i++) wrapper(i);
    if (order === 'late-metadata') for (let i = 0; i < 5; i++) f.tool(`wrapper-${i}`);
    for (let i = 0; i < 5; i++) f.bridge(`bridge-${i}`, 'started');
    for (const i of [3, 0, 4, 1, 2]) f.bridge(`bridge-${i}`, 'settled');
    if (order !== 'wrappers-first') for (const i of [4, 1, 3, 0, 2]) wrapper(i);
    // Status-only updates must not resurrect wrappers after correlation.
    for (let i = 0; i < 5; i++) f.tool(`wrapper-${i}`);
    await vi.advanceTimersByTimeAsync(149_999); expect(f.nudged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(f.nudged).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(150_000);
    expect(await f.result).toMatchObject({ idleMs: 300_000, toolInProgress: false });
    expect(vi.mocked(Logger.prototype.log).mock.calls.some(([line]) => String(line).includes('"decision":"nudge"'))).toBe(true);
    expect(f.request).toHaveBeenCalledOnce(); f.budget.dispose();
  });

  it('does not consume one settled bridge receipt for two distinct wrappers', async () => {
    const f = fixture(); f.bridge('bridge-1', 'started'); f.bridge('bridge-1', 'settled'); f.bridge('bridge-1', 'settled');
    for (const id of ['one', 'two']) f.tool(id, { title: 'Calling fs_read from kalio-runtime', kind: 'read' });
    await vi.advanceTimersByTimeAsync(150_000); expect(f.nudged).not.toHaveBeenCalled();
    f.bridge('bridge-2', 'started'); f.bridge('bridge-2', 'settled');
    await vi.advanceTimersByTimeAsync(150_000); expect(f.nudged).toHaveBeenCalledOnce();
    f.controller.abort(); await f.result; f.budget.dispose();
  });

  it('does not consume a receipt from a different Kalio tool', async () => {
    const f = fixture(); f.bridge('read', 'started'); f.bridge('read', 'settled');
    f.tool('write', { title: 'Calling fs_write from kalio-runtime', kind: 'edit' });
    await vi.advanceTimersByTimeAsync(150_000); expect(f.nudged).not.toHaveBeenCalled();
    f.bridge('write-result', 'started', 'fs_write'); f.bridge('write-result', 'settled', 'fs_write');
    await vi.advanceTimersByTimeAsync(150_000); expect(f.nudged).toHaveBeenCalledOnce();
    f.controller.abort(); await f.result; f.budget.dispose();
  });

  it('preserves a native tool even if its opaque id equals a settled bridge id, and releases on abort', async () => {
    const f = fixture(); f.tool('same-id', { kind: 'read' });
    f.bridge('same-id', 'started'); f.bridge('same-id', 'settled');
    await vi.advanceTimersByTimeAsync(900_000);
    expect(f.expired).not.toHaveBeenCalled(); expect(f.nudged).not.toHaveBeenCalled();
    f.controller.abort(); expect(await f.result).toBe('cancelled');
    expect(f.session.active).toBeUndefined(); expect(vi.getTimerCount()).toBe(0); f.budget.dispose();
  });

  it.each([{ name: 'read_file' }, { rawInput: { server: 'github', tool: 'fs_read' } }, { rawInput: { server: 'kalio-runtime', tool: 'fs_write' } }])(
    'does not settle a native tool with conflicting wrapper metadata: %j', async detail => {
      const f = fixture();
      f.tool('native', { ...detail, kind: 'read', title: 'Calling fs_read from kalio-runtime' });
      f.bridge('bridge', 'started'); f.bridge('bridge', 'settled');
      await vi.advanceTimersByTimeAsync(900_000);
      expect(f.expired).not.toHaveBeenCalled(); expect(f.nudged).not.toHaveBeenCalled();
      f.controller.abort(); await f.result; f.budget.dispose();
    });

  it('keeps a native tool alive beyond 300s, then restores a full 300s idle window on status-only completion', async () => {
    const f = fixture(false); f.tool('native', { kind: 'execute', name: 'exec' });
    f.tool('wrapper', { title: 'Calling fs_read from kalio-runtime', kind: 'read' });
    f.bridge('bridge', 'started'); f.bridge('bridge', 'settled');
    await vi.advanceTimersByTimeAsync(1_000_000);
    expect(f.expired).not.toHaveBeenCalled(); expect(f.nudged).not.toHaveBeenCalled();
    f.tool('native', { status: 'completed' });
    await vi.advanceTimersByTimeAsync(299_999); expect(f.expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(f.expired).toHaveBeenCalledOnce();
    await f.result; f.budget.dispose();
  });

  it('lets the Devin tool deadline expire before the outer watchdog for a native tool with no result', async () => {
    const f = fixture(); f.tool('native', { kind: 'read' });
    await vi.advanceTimersByTimeAsync(1_799_999); expect(f.expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await f.result).toMatchObject({ idleMs: 1_800_000, toolInProgress: true });
    expect(f.expired).not.toHaveBeenCalled(); f.budget.dispose();
  });

  it('logs decisions with pending ids/kinds and without private payloads', async () => {
    const f = fixture(); f.tool('native', { kind: 'execute', rawInput: { command: 'PRIVATE_ARGS' }, rawOutput: 'PRIVATE_OUTPUT' });
    f.bridge('bridge', 'started'); f.bridge('bridge', 'settled');
    await vi.advanceTimersByTimeAsync(1_800_000); await f.result;
    const lines = vi.mocked(Logger.prototype.log).mock.calls.map(([line]) => String(line));
    expect(lines.some(line => line.includes('skip_nudge'))).toBe(true);
    expect(lines.some(line => line.includes('timeout') && line.includes('native') && line.includes('execute'))).toBe(true);
    expect(lines.join('')).not.toMatch(/PRIVATE_ARGS|PRIVATE_OUTPUT|private prompt/); f.budget.dispose();
  });
});
