import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import { useAgentStore } from '../../store/agentStore';
import { useSessionStore, type AgentTurn } from '../../store/sessionStore';
import { AgentTurnBubble } from './AgentTurnBubble';

const { historyRender } = vi.hoisted(() => ({ historyRender: vi.fn() }));
vi.mock('./ToolCallBubble', () => ({
  LiveToolCallBubble: () => null,
  HistoryToolCallBubble: ({ callId }: { callId: string }) => {
    historyRender(callId);
    return <div data-testid="history-result">{callId}</div>;
  },
}));
vi.mock('./NativeToolAuditPanel', () => ({ NativeToolAuditPanel: () => null }));

describe('completed session with 256 tool results', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAgentStore.setState({ toolArgProgress: null, callIdToName: {}, cliChildProjections: {},
      pendingBudgetApprovals: {}, pendingConfirmations: {}, queuedDepthBySession: {},
      sessionStatusSnapshots: {}, runtimeActivitySnapshots: {} });
  });

  it('does not re-render all completed result chips for ongoing tool progress', () => {
    const results: ChatMessage[] = Array.from({ length: 256 }, (_, index) => ({
      id: `result-${index}`, sessionId: 'session-history', role: 'tool_result',
      toolCallId: `call-${index}`, content: JSON.stringify({ fixture_result: index, output: 'Measured result' }),
      createdAt: index + 1,
    }));
    const assistant: ChatMessage = { id: 'assistant-calls', sessionId: 'session-history',
      role: 'assistant', content: '', createdAt: 0, toolCalls: results.map(message => ({
        id: message.toolCallId!, name: 'fs_read', args: { path: 'fixture.txt' },
      })) };
    const messages = [assistant, ...results];
    const turn: AgentTurn = { id: 'turn-history', sessionId: 'session-history', done: true,
      items: results.map(message => ({ kind: 'tool', callId: message.toolCallId! })) };
    useSessionStore.setState({ sessions: [], messages, sessionMessages: {}, streamingChunks: {}, thinkingChunks: {} });
    render(<AgentTurnBubble turn={turn} toolActivities={[]} renderedMessages={messages} />);
    expect(screen.getAllByTestId('history-result')).toHaveLength(256);
    const initialRenders = historyRender.mock.calls.length;
    expect(initialRenders).toBe(256);
    for (let index = 1; index <= 20; index += 1) {
      act(() => useAgentStore.getState().setToolArgProgress({ toolName: 'fs_write',
        totalChars: index * 100, charsPerSec: 100 }));
    }
    const repeatedRenders = historyRender.mock.calls.length - initialRenders;
    console.info(`256-result fixture: ${initialRenders} initial chips; ${repeatedRenders} repeated chips for 20 progress updates`);
    expect(repeatedRenders).toBe(0);
  });
});

describe('burst of runtime events', () => {
  it('REGRESSION: settles after every update instead of scheduling one more from an effect', async () => {
    const sessionId = 'session-burst';
    useSessionStore.setState({ sessions: [], messages: [], sessionMessages: {}, streamingChunks: {}, thinkingChunks: {} });
    const turn: AgentTurn = { id: 'turn-burst', sessionId, done: true, items: [] };
    render(<AgentTurnBubble turn={turn} toolActivities={[]} renderedMessages={[]} />);

    // Outside act() React renders each store write by itself, as it does for a replay of socket events.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      for (let index = 0; index < 120; index += 1) {
        useAgentStore.setState({ callIdToName: { burst: `tool-${index}` } });
        await Promise.resolve();
      }
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
    expect(useAgentStore.getState().callIdToName).toEqual({ burst: 'tool-119' });
  });
});
