import { afterEach, describe, expect, it, vi } from 'vitest';
import { DevinCliAcpLLMSource } from './devin-cli-acp.llm-source';
import type { DevinAcpPromptInput } from './devin-cli-acp.host';
import { KalioMcpBridgeContextRegistry } from '../../common/kalio-mcp-bridge-context';
import type { LLMSourceParams } from '../chat/interfaces/llm-source.interface';
import { buildSubagentProviderOptions } from '../chat/subagent-provider-options';
import { createSubagentActivityObserver } from '../chat/subagent-execution-activity';
import { createSubagentExecutionBudget } from '../chat/subagent-execution-budget';

afterEach(() => vi.useRealTimers());

describe('Devin provider activity at ingress', () => {
  it.each(['thought', 'bridge-result'] as const)('keeps the branch alive with %s while the stream consumer is paused', async kind => {
    vi.useFakeTimers(); const expired = vi.fn();
    const controller = new AbortController();
    const budget = createSubagentExecutionBudget({ timeoutMs: 300_000, mode: 'idle', signal: controller.signal,
      isCurrent: () => true, onExpired: expired }); budget.start();
    const contexts = new KalioMcpBridgeContextRegistry();
    let active: DevinAcpPromptInput | undefined;
    let finish!: () => void;
    const completed = new Promise<void>(resolve => { finish = resolve; });
    const host = {
      ensureSession: async () => ({ sessionId: 'acp', cwd: 'C:\\fixture', processEpoch: 'epoch', resumed: false }),
      prompt: async (_id: string, _prompt: string, input: DevinAcpPromptInput) => {
        active = input;
        const release = input.onTurnStart?.(vi.fn(), controller.signal);
        try { input.onThought('initial'); await completed; input.onText('complete'); return 'end_turn' as const; }
        finally { release?.(); }
      },
    };
    const source = new DevinCliAcpLLMSource({ get: async () => host } as never,
      { get: async () => ({ filesystem: false, web: false, terminal: false }) } as never,
      { getToken: async () => 'fixture-token' } as never, contexts);
    const stream = source.stream({
      messages: [{ role: 'user', content: 'Inspect fixture' }], tools: [], sessionId: 'child', turnId: 'turn', messageId: 'answer',
      ...buildSubagentProviderOptions({ sessionId: 'child', turnId: 'turn', abortSignal: controller.signal, sessions: { bindExternalThread: vi.fn() } as never,
        onActivity: createSubagentActivityObserver({ sessionId: 'child', turnId: 'turn', noteActivity: budget.noteActivity }),
        executionProfile: { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2', approvalMode: 'kalio_strict',
          enabled: true, capabilitiesVersion: '1', createdAt: 0, updatedAt: 0 },
      }),
    });
    try {
      expect((await stream.next()).value).toEqual({ type: 'thinking_delta', delta: 'initial' });
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(240_000);
        if (kind === 'thought') active!.onThought('more reasoning');
        else contexts.get('child')!.onBridgeActivity!({ callId: `bridge-${i}`, state: 'settled' });
        expect(expired).not.toHaveBeenCalled();
      }
      await vi.advanceTimersByTimeAsync(299_999); expect(expired).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1); expect(expired).toHaveBeenCalledOnce();
    } finally { finish(); await stream.return(undefined); budget.dispose(); }
  });
  it('reports nonempty thoughts and bridge phases with turn identity and no content before consuming chunks', async () => {
    const contexts = new KalioMcpBridgeContextRegistry();
    const audit = vi.fn(); const guardActivity = vi.fn();
    const host = {
      ensureSession: async () => ({ sessionId: 'acp', cwd: 'C:\\fixture', processEpoch: 'epoch', resumed: false }),
      prompt: async (_id: string, _prompt: string, input: DevinAcpPromptInput) => {
        const release = input.onTurnStart?.(guardActivity, new AbortController().signal);
        try {
          input.onThought(''); input.onThought('private reasoning'); input.onThought('private reasoning');
          const activity = contexts.get('child')?.onBridgeActivity;
          for (const state of ['started', 'waiting', 'resolved', 'settled'] as const) activity?.({ callId: 'bridge', state });
          const progress = audit.mock.calls.map(([event]) => event).filter((event: { eventName: string }) =>
            event.eventName === 'devin-cli-acp.thought' || event.eventName === 'devin-cli-acp.bridge');
          expect(progress).toHaveLength(4);
          expect(progress.map(event => event.data)).toEqual([
            { kalioSessionId: 'child', turnId: 'turn', chunkId: 'answer:1' },
            { kalioSessionId: 'child', turnId: 'turn', chunkId: 'answer:2' },
            { kalioSessionId: 'child', turnId: 'turn', callId: 'bridge', state: 'started' },
            { kalioSessionId: 'child', turnId: 'turn', callId: 'bridge', state: 'settled' },
          ]);
          expect(guardActivity.mock.calls.map(([activity]) => activity.state)).toEqual(['started', 'waiting', 'resolved', 'settled']);
          input.onIdleNudge?.();
          expect(audit.mock.calls.filter(([event]) => event.eventName === 'devin-cli-acp.thought' || event.eventName === 'devin-cli-acp.bridge')).toHaveLength(4);
          input.onNativeToolWait?.('native', 'started'); input.onNativeToolWait?.('native', 'settled');
          expect(audit.mock.calls.filter(([event]) => event.eventName === 'devin-cli-acp.native_tool_wait').map(([event]) => event.data)).toEqual([
            { kalioSessionId: 'child', turnId: 'turn', toolCallId: 'native', state: 'started' },
            { kalioSessionId: 'child', turnId: 'turn', toolCallId: 'native', state: 'settled' },
          ]);
          input.onToolActivity?.({ toolCallId: 'wrapper', status: 'in_progress', title: 'Calling fs_read from kalio-runtime', kind: 'read' });
          input.onToolActivity?.({ toolCallId: 'wrapper', status: 'completed' });
          input.onToolActivity?.({ toolCallId: 'native', status: 'in_progress', kind: 'read' });
          input.onToolActivity?.({ toolCallId: 'native', status: 'completed' });
          expect(audit.mock.calls.filter(([event]) => event.eventName === 'devin-cli-acp.tool').map(([event]) => event.data.nativeCategory))
            .toEqual([null, null, 'filesystem', 'filesystem']);
          input.onText('complete');
          return 'end_turn' as const;
        } finally { release?.(); }
      },
    };
    const source = new DevinCliAcpLLMSource({ get: async () => host } as never,
      { get: async () => ({ filesystem: false, web: false, terminal: false }) } as never,
      { getToken: async () => 'fixture-token' } as never, contexts);
    const params: LLMSourceParams = {
      messages: [{ role: 'user', content: 'Inspect fixture' }], tools: [], sessionId: 'child', turnId: 'turn', messageId: 'answer',
      onExternalAudit: audit,
      executionProfile: { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2', approvalMode: 'kalio_strict',
        enabled: true, capabilitiesVersion: '1', createdAt: 0, updatedAt: 0 },
    };
    for await (const _chunk of source.stream(params)) { /* Consume only after synchronous ingress assertions. */ }
    expect(contexts.get('child')).toBeUndefined();
  });
});
