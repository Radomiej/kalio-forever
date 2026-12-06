import type { ClientConnection, StopReason } from '@agentclientprotocol/sdk';
import { afterEach, expect, it, vi } from 'vitest';
import { KalioMcpBridgeContextRegistry } from '../../common/kalio-mcp-bridge-context';
import { buildSubagentProviderOptions } from '../chat/subagent-provider-options';
import { createSubagentActivityObserver } from '../chat/subagent-execution-activity';
import { createSubagentExecutionBudget } from '../chat/subagent-execution-budget';
import { DevinCliAcpLLMSource } from './devin-cli-acp.llm-source';
import type { DevinAcpPromptInput } from './devin-cli-acp.types';
import { runGuardedDevinPrompt, type ActiveDevinTurn } from './devin-cli-acp.execution-guard';

afterEach(() => vi.useRealTimers());

it('holds the real source -> provider callback -> branch budget only for guard-classified native work', async () => {
  vi.useFakeTimers();
  const controller = new AbortController(); const expired = vi.fn();
  const budget = createSubagentExecutionBudget({ timeoutMs: 300_000, mode: 'idle', signal: controller.signal,
    isCurrent: () => true, onExpired: expired }); budget.start();
  const contexts = new KalioMcpBridgeContextRegistry();
  const session: { active?: ActiveDevinTurn } = {};
  let reply!: (value: { stopReason: StopReason }) => void;
  const connection = { agent: {
    request: () => new Promise<{ stopReason: StopReason }>(resolve => { reply = resolve; }),
    notify: async () => undefined,
  } } as unknown as ClientConnection;
  const host = {
    ensureSession: async () => ({ sessionId: 'acp', cwd: 'C:\fixture', processEpoch: 'epoch', resumed: false }),
    prompt: (_id: string, prompt: string, input: DevinAcpPromptInput) => {
      const result = runGuardedDevinPrompt(connection, session, 'acp', prompt, input, undefined,
        { idleMs: 300_000, toolMs: 1_800_000, nudgeMs: 0, cancelSettleMs: 0, sessionNewMs: 1000 });
      session.active!.onThought('initial'); return result;
    },
  };
  const source = new DevinCliAcpLLMSource({ get: async () => host } as never,
    { get: async () => ({ filesystem: false, web: false, terminal: false }) } as never,
    { getToken: async () => 'fixture-token' } as never, contexts);
  const stream = source.stream({
    messages: [{ role: 'user', content: 'Inspect fixture' }], tools: [], sessionId: 'child', turnId: 'turn', messageId: 'answer',
    ...buildSubagentProviderOptions({ sessionId: 'child', turnId: 'turn', abortSignal: controller.signal,
      sessions: { bindExternalThread: vi.fn() } as never,
      onActivity: createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity,
        beginManualToolWait: budget.beginManualToolWait }),
      executionProfile: { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2', approvalMode: 'kalio_strict',
        enabled: true, capabilitiesVersion: '1', createdAt: 0, updatedAt: 0 },
    }),
  });
  try {
    await stream.next();
    session.active!.onToolActivity!({ toolCallId: 'native', status: 'in_progress', kind: 'execute' });
    await vi.advanceTimersByTimeAsync(900_000); expect(expired).not.toHaveBeenCalled();
    session.active!.onToolActivity!({ toolCallId: 'native', status: 'failed' });
    // A wrapper received after its bridge receipt must not retain a native wait or resurrect pending work.
    for (const state of ['started', 'settled'] as const) contexts.get('child')!.onBridgeActivity!({ callId: 'bridge', state, toolName: 'fs_read' });
    session.active!.onToolActivity!({ toolCallId: 'wrapper', status: 'in_progress', kind: 'read', title: 'Calling fs_read from kalio-runtime' });
    await vi.advanceTimersByTimeAsync(299_999); expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(expired).toHaveBeenCalledOnce();
  } finally {
    if (session.active) session.active.onText('complete');
    reply({ stopReason: 'end_turn' }); await stream.return(undefined); budget.dispose();
  }
});
