import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, ResponseAttribution } from '@kalio/types';
import { useSessionStore } from '../../../store/sessionStore';
import type { ExecutionGraphNode } from './executionGraphModel';
import { ExecutionGraphNodeCard } from './ExecutionGraphNodeCard';

const haiku: ResponseAttribution = { runtimeKind: 'direct-llm', provider: 'anthropic', model: 'claude-haiku-5-5' };
const luna: ResponseAttribution = { runtimeKind: 'direct-llm', provider: 'openai', model: 'gpt-6-luna' };
const codex: ResponseAttribution = { runtimeKind: 'codex-app-server', model: 'gpt-6-sol' };
const assistant = (id: string, sessionId: string, turnId: string, attribution?: ResponseAttribution): ChatMessage =>
  ({ id, sessionId, role: 'assistant', content: id, turnId, createdAt: 1, ...(attribution ? { attribution } : {}) });

function node(partial: Partial<ExecutionGraphNode> & Pick<ExecutionGraphNode, 'payload' | 'kind'>): ExecutionGraphNode {
  return { id: 'n1', title: 'Node', subtitle: '', status: 'success', column: 0, row: 0, x: 0, y: 0, width: 240, height: 120, ...partial } as ExecutionGraphNode;
}

function renderCard(graphNode: ExecutionGraphNode) {
  const noop = () => undefined;
  return render(<ExecutionGraphNodeCard cardDensity="detailed" node={graphNode} related selected={false} onSelect={noop}
    onPointerDown={noop} onPointerMove={noop} onPointerUp={noop} onPointerCancel={noop} onConnectorPointerDown={noop}
    onConnectorPointerMove={noop} onConnectorPointerUp={noop} onConnectorPointerCancel={noop} spacePanning={false} zoom={1} />);
}

describe('Execution Graph node attribution badges', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessionMessages: {
        main: [assistant('a1', 'main', 'turn-1', haiku), assistant('a2', 'main', 'turn-1', luna), assistant('a3', 'main', 'turn-2', haiku)],
        child: [assistant('c1', 'child', 'ct', codex), assistant('legacy', 'child', 'ct2')],
        legacy: [assistant('l1', 'legacy', 'lt')],
      },
    });
  });

  it('badges a turn node with every model used inside that turn only', () => {
    renderCard(node({ kind: 'turn', sessionId: 'main', turnId: 'turn-1', payload: { kind: 'turn', turn: { id: 'turn-1', sessionId: 'main', items: [], done: true } as never,
      textPreview: null, toolCount: 0, thinkingCount: 0, thinkingPreviews: [], actorLabel: null, modelLabel: null } }));
    expect(screen.getAllByTestId('response-model-badge').map((el) => el.getAttribute('data-model'))).toEqual(['claude-haiku-5-5', 'gpt-6-luna']);
  });

  it('badges an AgentFlow node from its child session and ignores legacy replies', () => {
    renderCard(node({ kind: 'agent-flow', payload: { kind: 'agent-flow', childExecutionKind: 'sub_agentflow', result: null, childSessionId: 'child', graphRunId: 'g', inputPrompt: null } }));
    const badge = screen.getByTestId('response-model-badge');
    expect(badge).toHaveTextContent('Codex CLI · gpt-6-sol');
    expect(badge).toHaveAttribute('data-provider', 'codex-app-server');
  });

  it('badges a final-answer node from its message and renders nothing for legacy sessions', () => {
    const { unmount } = renderCard(node({ kind: 'final-answer', payload: { kind: 'final-answer', turn: { id: 't', sessionId: 'main', items: [], done: true } as never,
      message: assistant('f', 'main', 't', luna) } }));
    expect(screen.getByTestId('response-model-badge')).toHaveTextContent('OpenAI · gpt-6-luna');
    unmount();
    renderCard(node({ kind: 'agent-flow', payload: { kind: 'agent-flow', childExecutionKind: 'sub_agentflow', result: null, childSessionId: 'legacy', graphRunId: 'g', inputPrompt: null } }));
    expect(screen.queryByTestId('response-model-badge')).toBeNull();
  });
});
