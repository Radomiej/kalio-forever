import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientConnection } from '@agentclientprotocol/sdk';
import type { CallToolRequest, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { KalioMcpBridgeService } from './kalio-mcp-bridge.service';
import { KalioMcpBridgeContextRegistry, type NativeToolDispatch } from '../../common/kalio-mcp-bridge-context';
import { runGuardedDevinPrompt, type ActiveDevinTurn } from '../agent-runtime/devin-cli-acp.execution-guard';

/** Exercises the actual bridge handler and Devin guard without binding an HTTP listener. */
describe('Devin bridge approval lifecycle without a server', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(['approve', 'deny', 'throw', 'stop'] as const)('settles %s, pauses the watchdog, and cleans the exact turn lease', async decision => {
    const registry = new KalioMcpBridgeContextRegistry();
    const controller = new AbortController();
    let resolveDecision!: () => void;
    const waiting = new Promise<void>(resolve => { resolveDecision = resolve; });
    let observedAbort: AbortSignal | undefined;
    const activity = vi.fn();
    const dispatch: NativeToolDispatch = async (call, options) => {
      observedAbort = options.abortSignal;
      options.onApprovalProgress?.('waiting');
      await Promise.race([waiting, new Promise<void>(resolve => options.abortSignal.addEventListener('abort', () => resolve(), { once: true }))]);
      if (decision === 'throw') throw new Error('dispatcher rejected');
      options.onApprovalProgress?.('resolved');
      return { callId: call.id, status: decision === 'approve' ? 'success' : 'cancelled', data: null };
    };
    const bridge = new KalioMcpBridgeService({ getToolMetas: () => [{ name: 'fs_write', description: 'fixture',
      parameters: { type: 'object' }, requiresConfirmation: true }] } as never, {} as never, registry, {} as never);
    const direct = bridge as unknown as { runToolCall(connection: unknown, request: CallToolRequest,
      extra: { requestId: string; signal: AbortSignal; sendNotification: () => Promise<void> }): Promise<CallToolResult> };
    const session: { active?: ActiveDevinTurn; poisoned?: boolean } = {};
    const connection = { agent: {
      request: async () => {
        const result = await direct.runToolCall({ id: 'bridge', context: { sessionId: 'kalio', dynamicContextRequired: true,
          allowedToolNames: new Set(['fs_write']) } }, { method: 'tools/call', params: { name: 'fs_write', arguments: {} } },
        { requestId: '1', signal: new AbortController().signal, sendNotification: async () => undefined });
        return { stopReason: result.isError ? 'cancelled' : 'end_turn' };
      }, notify: vi.fn(async () => undefined),
    } } as unknown as ClientConnection;
    const result = runGuardedDevinPrompt(connection, session, 'acp', 'one', { signal: controller.signal,
      onText: vi.fn(), onThought: vi.fn(), onPermission: async () => 'accept',
      onTurnStart: (observe, signal) => registry.activate({ sessionId: 'kalio', dispatchNativeTool: dispatch, abortSignal: signal,
        onBridgeActivity: event => { activity(event); observe?.(event); } }),
    }, undefined, { idleMs: 100, toolMs: 200, cancelSettleMs: 0, sessionNewMs: 100 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.active).toBeDefined(); expect(observedAbort?.aborted).toBe(false);
    if (decision === 'stop') controller.abort(); else resolveDecision();
    const outcome = await result;
    if (decision === 'throw') expect(outcome).toMatchObject({ message: 'dispatcher rejected' });
    else expect(outcome).toBe(decision === 'stop' ? 'cancelled' : 'end_turn');
    expect(activity).toHaveBeenCalledWith({ callId: 'mcp-bridge-1', state: 'started', toolName: 'fs_write' });
    expect(activity).toHaveBeenCalledWith({ callId: 'mcp-bridge-1', state: 'waiting', toolName: 'fs_write' });
    expect(activity).toHaveBeenCalledWith({ callId: 'mcp-bridge-1', state: 'settled', toolName: 'fs_write' });
    expect(registry.get('kalio')).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });
});
