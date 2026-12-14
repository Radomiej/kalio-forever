import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AgentTurnBubble } from './AgentTurnBubble';
import { PendingAssistantBubble } from './ChatInterface.Parts';
import type { ChatMessage, ChatSession } from '@kalio/types';
import type { ToolActivity } from '../../store/agentStore';
import type { AgentTurn, AgentTurnItem } from '../../store/sessionStore';
import { eventBus } from '../../services/eventBus';
import { apiClient } from '../../services/apiClient';
import { buildTurnsFromHistory, mergeFetchedMessages } from './chatUtils';

// ── Mocks ────────────────────────────────────────────────────────────────────

const mockMessages: ChatMessage[] = [];
let mockSessions: ChatSession[] = [{ id: 's1', personaId: 'default', title: 'Main session', createdAt: 1, updatedAt: 1 }];
let mockStreamingChunks: Record<string, string> = {};
let mockThinkingChunks: Record<string, string> = {};
const markdownViewerSpy = vi.fn(({ content }: { content: string }) => <div data-testid="markdown-viewer">{content}</div>);

function buildSessionStoreState() {
  return {
    sessions: mockSessions,
    sessionMessages: { s1: mockMessages },
    streamingChunks: mockStreamingChunks,
    thinkingChunks: mockThinkingChunks,
    messages: mockMessages,
  };
}

vi.mock('../../store/sessionStore', () => ({
  useSessionStore: <T,>(selector?: (state: ReturnType<typeof buildSessionStoreState>) => T) => {
    const state = buildSessionStoreState();
    return selector ? selector(state) : state;
  },
}));

// Provide callIdToName with a known mapping for regression tests
const KNOWN_CALL_ID = 'call_1777207759460_1';
const mockAgentStoreState = {
  callIdToName: { [KNOWN_CALL_ID]: 'raapp_create' },
  toolArgProgress: null as { toolName: string; totalChars: number; charsPerSec: number } | null,
  setCanvasOpen: vi.fn(),
  setCanvasFocus: vi.fn(),
  cliChildProjections: {} as Record<string, {
    childSessionId: string;
    parentSessionId: string;
    parentCallId: string;
    agentId: string;
    status: 'running' | 'completed' | 'failed' | 'stopped' | 'pending';
    lastOutput: string;
    toolName: string;
    childTitle?: string;
  }>,
  pendingBudgetApprovals: {} as Record<string, Array<{
    requestId: string;
    sessionId: string;
    currentLimit: number;
    usedIterations: number;
  }>>,
  pendingConfirmations: {} as Record<string, unknown>,
  activeAgentLoops: {} as Record<string, { sessionId: string }>,
  queuedDepthBySession: {} as Record<string, number>,
  sessionStatusSnapshots: {} as Record<string, unknown>,
  runtimeActivitySnapshots: {} as Record<string, unknown>,
  removePendingBudgetApproval: vi.fn(),
};

vi.mock('../../store/agentStore', () => ({
  useAgentStore: <T,>(selector?: (state: typeof mockAgentStoreState) => T) =>
    selector ? selector(mockAgentStoreState) : mockAgentStoreState,
}));

vi.mock('../../services/eventBus', () => ({
  eventBus: {
    approveAgentBudget: vi.fn(),
  },
}));

vi.mock('../../services/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../../services/apiClient')>('../../services/apiClient');
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      post: vi.fn(),
    },
  };
});

vi.mock('../../components/markdown/MarkdownViewer', () => ({
  MarkdownViewer: (props: { content: string }) => markdownViewerSpy(props),
}));

// Mock child tool call bubbles so we can assert their presence
vi.mock('./ToolCallBubble', () => ({
  LiveToolCallBubble: ({ activity }: { activity: ToolActivity }) => (
    <div data-testid={`live-tool-${activity.callId}`}>{activity.toolName}</div>
  ),
  HistoryToolCallBubble: ({ toolName, callId, content, isAnswered, defaultOpenOverride }: { toolName: string; callId: string; content: string; isAnswered?: boolean; defaultOpenOverride?: boolean }) => (
    <div
      data-testid={`history-tool-${toolName}`}
      data-call-id={callId}
      data-result={content}
      data-answered={String(isAnswered ?? false)}
      data-default-open={defaultOpenOverride === undefined ? 'unset' : String(defaultOpenOverride)}
    >
      {toolName}
      {isAnswered && <span>Interactive app — answer submitted</span>}
    </div>
  ),
}));

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeMsg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'msg-1',
    sessionId: 's1',
    role: 'assistant',
    content: '',
    createdAt: Date.now(),
    ...overrides,
  } as ChatMessage;
}

function makeTurn(items: AgentTurnItem[], done = true): AgentTurn {
  return {
    id: 'turn-1',
    sessionId: 's1',
    items,
    done,
  };
}

describe('AgentTurnBubble', () => {
  it('retains postapproval tool chips after final hydration without remount', () => {
    const calls = [
      { id: 'pre-approval', name: 'fs_read', args: {} },
      { id: 'post-approval', name: 'fs_write', args: {} },
      { id: 'output', name: 'fs_list', args: {} },
    ];
    const local = makeMsg({ id: 'assistant-approval', createdAt: 2,
      turnId: 'turn-approval', promptMessageId: 'prompt-approval', toolCalls: [calls[0]] });
    const prompt = makeMsg({ id: 'prompt-approval', role: 'user', content: 'Build it', createdAt: 1 });
    mockMessages.push(prompt, local);
    const liveTurn = { ...buildTurnsFromHistory(mockMessages, 's1')[0], done: false,
      items: [...buildTurnsFromHistory(mockMessages, 's1')[0].items,
        { kind: 'tool' as const, callId: calls[1].id }] };
    const { rerender } = render(<AgentTurnBubble turn={liveTurn} toolActivities={[
      { callId: calls[1].id, toolName: calls[1].name, args: {}, status: 'running', startedAt: 3 },
    ]} />);
    const mountedBubble = screen.getByTestId('agent-turn-bubble');
    expect(screen.getByTestId('live-tool-post-approval')).toHaveTextContent('fs_write');

    const durable = { ...local, content: 'Approval build finished', toolCalls: calls };
    const results = calls.map((call, index) => makeMsg({ id: `result-${call.id}`,
      role: 'tool_result', toolCallId: call.id, content: `result-${call.id}`, createdAt: 4 + index }));
    const hydrated = mergeFetchedMessages(mockMessages, [prompt, durable, ...results]);
    mockMessages.splice(0, mockMessages.length, ...hydrated);
    const finalTurn = buildTurnsFromHistory(hydrated, 's1')[0];
    expect(finalTurn.done).toBe(true);
    rerender(<AgentTurnBubble turn={finalTurn} toolActivities={[]} />);

    expect(screen.getByTestId('agent-turn-bubble')).toBe(mountedBubble);
    expect(screen.queryAllByTestId(/^live-tool-/)).toHaveLength(0);
    const chips = screen.getAllByTestId(/^history-tool-/);
    expect(chips).toHaveLength(calls.length);
    calls.forEach((call, index) => {
      expect(chips.filter((chip) => chip.getAttribute('data-call-id') === call.id)).toHaveLength(1);
      expect(chips[index]).toHaveAttribute('data-call-id', call.id);
      expect(screen.getAllByTestId(`history-tool-${call.name}`)).toHaveLength(1);
      expect(chips[index]).toHaveTextContent(call.name);
      expect(chips.filter((chip) => chip.getAttribute('data-result') === results[index].content)).toHaveLength(1);
    });
    expect(screen.getAllByText('Approval build finished')).toHaveLength(1);
  });

  it('badges the turn with each distinct recorded model, live and after hydration, and omits legacy turns', () => {
    const haiku = { runtimeKind: 'direct-llm' as const, provider: 'anthropic', model: 'claude-haiku-5-5' };
    const luna = { runtimeKind: 'direct-llm' as const, provider: 'openai', model: 'gpt-6-luna' };
    mockMessages.push(
      makeMsg({ id: 'a1', content: 'Step one', turnId: 'turn-1', attribution: haiku }),
      makeMsg({ id: 'a2', content: 'Step two', turnId: 'turn-1', attribution: luna, streaming: true }),
    );
    mockStreamingChunks = { a2: 'Step two' };
    const items: AgentTurnItem[] = [{ kind: 'text', messageId: 'a1' }, { kind: 'text', messageId: 'a2' }];
    const { rerender } = render(<AgentTurnBubble turn={makeTurn(items, false)} toolActivities={[]} />);
    expect(screen.getAllByTestId('response-model-badge').map((badge) => badge.getAttribute('data-model')))
      .toEqual(['claude-haiku-5-5', 'gpt-6-luna']);
    mockMessages.splice(0, mockMessages.length, makeMsg({ id: 'a1', content: 'Step one' }), makeMsg({ id: 'a2', content: 'Step two' }));
    mockStreamingChunks = {};
    rerender(<AgentTurnBubble turn={makeTurn(items, true)} toolActivities={[]} />);
    expect(screen.queryByTestId('response-model-badge')).toBeNull();
  });

  it.each([true, false])('does not animate retained thinking during an answer (done=%s)', (done) => {
    mockThinkingChunks = { 'msg-1': 'Prior reasoning' };
    mockStreamingChunks = done ? {} : { 'msg-1': 'Answer arriving' };
    mockMessages.push(makeMsg({ content: done ? 'Final answer' : '', streaming: !done }));
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'thinking', messageId: 'msg-1' }, { kind: 'text', messageId: 'msg-1' }], done)} toolActivities={[]} />);
    const button = screen.getByRole('button', { name: 'Thinking' });
    expect(button.querySelector('.animate-pulse, .loading')).toBeNull();
    fireEvent.click(button);
    expect(screen.getByText('Prior reasoning')).toBeInTheDocument();
  });

  it('animates actual active thinking before the answer', () => {
    mockThinkingChunks = { 'msg-1': 'Current reasoning' };
    mockMessages.push(makeMsg({ streaming: true }));
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'thinking', messageId: 'msg-1' }], false)} toolActivities={[]} />);
    expect(screen.getByRole('button', { name: 'Thinking' }).querySelector('.animate-pulse')).not.toBeNull();
  });

  it('stops thinking animation on the same mounted bubble as answer and completion arrive', () => {
    mockThinkingChunks = { 'msg-1': 'Retained reasoning' };
    mockMessages.push(makeMsg({ streaming: true }));
    const thinkingItem: AgentTurnItem = { kind: 'thinking', messageId: 'msg-1' };
    const textItem: AgentTurnItem = { kind: 'text', messageId: 'msg-1' };
    const { rerender } = render(<AgentTurnBubble turn={makeTurn([thinkingItem], false)} toolActivities={[]} />);
    const mounted = screen.getByTestId('agent-turn-bubble');
    expect(screen.getByRole('button', { name: 'Thinking' }).querySelector('.loading')).not.toBeNull();

    mockStreamingChunks = { 'msg-1': 'Answer arriving' };
    rerender(<AgentTurnBubble turn={makeTurn([thinkingItem, textItem], false)} toolActivities={[]} />);
    expect(screen.getByTestId('agent-turn-bubble')).toBe(mounted);
    expect(screen.getAllByRole('button', { name: 'Thinking' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Thinking' }).querySelector('.loading, .animate-pulse')).toBeNull();
    expect(screen.getByTestId('markdown-viewer')).toHaveTextContent('Answer arriving');

    mockMessages[0] = makeMsg({ content: 'Final answer', thinking: 'Retained reasoning' });
    mockStreamingChunks = {};
    rerender(<AgentTurnBubble turn={makeTurn([thinkingItem, textItem], true)} toolActivities={[]} />);
    expect(screen.getByTestId('agent-turn-bubble')).toBe(mounted);
    expect(screen.getByRole('button', { name: 'Thinking' }).querySelector('.loading, .animate-pulse')).toBeNull();
    expect(screen.getByTestId('markdown-viewer')).toHaveTextContent('Final answer');
    expect(screen.queryByTestId('streaming-indicator')).not.toBeInTheDocument();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mockMessages.length = 0; // Clear mock messages
    mockSessions = [{ id: 's1', personaId: 'default', title: 'Main session', createdAt: 1, updatedAt: 1 }];
    mockStreamingChunks = {};
    mockThinkingChunks = {};
    mockAgentStoreState.toolArgProgress = null;
    mockAgentStoreState.setCanvasOpen.mockClear();
    mockAgentStoreState.setCanvasFocus.mockClear();
    mockAgentStoreState.cliChildProjections = {};
    mockAgentStoreState.pendingBudgetApprovals = {};
    mockAgentStoreState.pendingConfirmations = {};
    mockAgentStoreState.activeAgentLoops = {};
    mockAgentStoreState.queuedDepthBySession = {};
    mockAgentStoreState.sessionStatusSnapshots = {};
    mockAgentStoreState.runtimeActivitySnapshots = {};
    mockAgentStoreState.removePendingBudgetApproval.mockClear();
    markdownViewerSpy.mockClear();
    vi.mocked(apiClient.post).mockReset();
    vi.mocked(apiClient.post).mockRejectedValue(new Error('unexpected apiClient.post call'));
  });

  it('renders agent turn bubble with data-testid', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Hello' }));
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }])} toolActivities={[]} />);
    expect(screen.getByTestId('agent-turn-bubble')).toBeInTheDocument();
  });

  it('keeps agent answers visually compact inside the wide chat lane', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Hello' }));
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }])} toolActivities={[]} />);

    const lane = screen.getByTestId('agent-turn-bubble').firstElementChild;
    expect(lane).toHaveClass('max-w-none');
    expect(lane?.querySelector('.group')).toHaveClass('px-2.5', 'py-1.5', 'gap-1');
  });

  it('shows thinking block when thinkingChunks exist', () => {
    mockThinkingChunks = { 'msg-1': 'I need to think about this...' };
    mockMessages.push(makeMsg({ id: 'msg-1', role: 'assistant', content: 'Hello' }));
    render(
      <AgentTurnBubble turn={makeTurn([{ kind: 'thinking', messageId: 'msg-1' }, { kind: 'text', messageId: 'msg-1' }])} toolActivities={[]} />
    );

    expect(screen.getByTestId('agent-turn-bubble')).toBeInTheDocument();
  });

  it('renders markdown for assistant content', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: '**bold** text' }));
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }])} toolActivities={[]} />);
    expect(screen.getByTestId('markdown-viewer')).toHaveTextContent('**bold** text');
  });

  it('does not rerender turn markdown for an unrelated streaming chunk', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Hello' }));
    const turn = makeTurn([{ kind: 'text', messageId: 'msg-1' }], false);
    const { rerender } = render(<AgentTurnBubble turn={turn} toolActivities={[]} />);

    expect(markdownViewerSpy).toHaveBeenCalledTimes(1);

    mockStreamingChunks = { other: 'foreign update' };
    rerender(<AgentTurnBubble turn={turn} toolActivities={[]} />);

    expect(markdownViewerSpy).toHaveBeenCalledTimes(1);
  });

  it('renders a runtime-only AgentFlow continuation action for the active turn', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: {
        run: {
          id: 'flow-run-1',
          parentSessionId: 's1',
          childSessionId: 'flow-child-1',
          openChatSessionId: 'flow-child-1',
          openGraphRunId: 'flow-run-1',
          flowDefinitionId: 'goal_guard_delivery_loop',
          status: 'running',
          startMode: 'durable',
          returnMode: 'summary',
          createdAt: 1,
          updatedAt: 2,
        },
        events: [],
      },
    });
    mockSessions = [
      { id: 's1', personaId: 'default', title: 'Main session', createdAt: 1, updatedAt: 1 },
      { id: 'flow-child-1', personaId: 'default', title: 'Goal Guard AgentFlow', kind: 'agent-flow', parentSessionId: 's1', createdAt: 2, updatedAt: 2 },
    ];
    mockAgentStoreState.runtimeActivitySnapshots = {
      s1: {
        sessionId: 's1',
        childExecutions: [
          {
            id: 'child-flow-1',
            kind: 'agent_flow',
            parentSessionId: 's1',
            childSessionId: 'flow-child-1',
            flowRunId: 'flow-run-1',
            label: 'Goal Guard',
            status: 'waiting',
            updatedAt: 2,
          },
        ],
        toolActivities: [],
        activeAgentRuns: [],
        queuedDepth: 0,
        generatedAt: 2,
      },
    };

    render(<AgentTurnBubble turn={makeTurn([], false)} toolActivities={[]} />);

    expect(screen.getByTestId('turn-agentflow-continuation-flow-run-1')).toHaveTextContent('Goal Guard AgentFlow');
    expect(screen.getByTestId('turn-agentflow-continuation-flow-run-1')).toHaveTextContent('Waiting on orchestrator');

    fireEvent.click(screen.getByTestId('resume-agentflow-flow-run-1'));

    expect(apiClient.post).toHaveBeenCalledWith('/api/agent-flows/runs/flow-run-1/resume', { input: 'Continue.' });
  });

  it('REGRESSION: prefers renderedMessages over raw store scaffold text for branch transcript output', () => {
    mockMessages.push(makeMsg({
      id: 'msg-branch-1',
      content: '[MockLLM] Echo: Architecture: Strategic Decision Council v0.1.0\nSlot: Analyst (participant)\nTask: Assess repo.\n\nRecommendation: Keep the existing API boundary.',
    }));

    render(
      <AgentTurnBubble
        turn={makeTurn([{ kind: 'text', messageId: 'msg-branch-1' }])}
        toolActivities={[]}
        renderedMessages={[makeMsg({
          id: 'msg-branch-1',
          content: 'Recommendation: Keep the existing API boundary.',
        })]}
      />,
    );

    expect(screen.getByTestId('markdown-viewer')).toHaveTextContent('Recommendation: Keep the existing API boundary.');
    expect(screen.queryByText(/Architecture: Strategic Decision Council/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Slot: Analyst/i)).not.toBeInTheDocument();
  });

  it('REGRESSION: hides duplicated assistant text within one turn while keeping the tool chip', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-before-tool', content: 'Same final answer' }),
      makeMsg({
        id: 'msg-tool-host',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc-dup', name: 'fs_read', args: { path: 'README.md' } }],
      }),
      makeMsg({ id: 'msg-after-tool', content: 'Same final answer' }),
      makeMsg({ id: 'msg-tool-result', role: 'tool_result', content: '{"ok":true}', toolCallId: 'tc-dup' }),
    );

    render(
      <AgentTurnBubble
        turn={makeTurn([
          { kind: 'text', messageId: 'msg-before-tool' },
          { kind: 'tool', callId: 'tc-dup' },
          { kind: 'text', messageId: 'msg-after-tool' },
        ])}
        toolActivities={[]}
      />,
    );

    expect(screen.getAllByTestId('markdown-viewer')).toHaveLength(1);
    expect(screen.getByTestId('history-tool-fs_read')).toBeInTheDocument();
  });

  it('REGRESSION: keeps identical assistant text visible when it belongs to separate turn bubbles', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-turn-1', content: 'Same final answer', turnId: 'turn-1' }),
      makeMsg({ id: 'msg-turn-2', content: 'Same final answer', turnId: 'turn-2' }),
    );

    render(
      <>
        <AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-turn-1' }])} toolActivities={[]} />
        <AgentTurnBubble
          turn={{
            ...makeTurn([{ kind: 'text', messageId: 'msg-turn-2' }]),
            id: 'turn-2',
          }}
          toolActivities={[]}
        />
      </>,
    );

    const markdowns = screen.getAllByTestId('markdown-viewer');
    expect(markdowns).toHaveLength(2);
    expect(markdowns[0]).toHaveTextContent('Same final answer');
    expect(markdowns[1]).toHaveTextContent('Same final answer');
  });

  it('keeps distinct assistant texts from separate iterations visible', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-before-tool', content: 'Interim answer' }),
      makeMsg({
        id: 'msg-tool-host',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc-distinct', name: 'fs_read', args: { path: 'README.md' } }],
      }),
      makeMsg({ id: 'msg-after-tool', content: 'Updated final answer' }),
      makeMsg({ id: 'msg-tool-result', role: 'tool_result', content: '{"ok":true}', toolCallId: 'tc-distinct' }),
    );

    render(
      <AgentTurnBubble
        turn={makeTurn([
          { kind: 'text', messageId: 'msg-before-tool' },
          { kind: 'tool', callId: 'tc-distinct' },
          { kind: 'text', messageId: 'msg-after-tool' },
        ])}
        toolActivities={[]}
      />,
    );

    const markdowns = screen.getAllByTestId('markdown-viewer');
    expect(markdowns).toHaveLength(2);
    expect(markdowns[0]).toHaveTextContent('Interim answer');
    expect(markdowns[1]).toHaveTextContent('Updated final answer');
  });

  it('F5 selects the complete durable Finalizer report instead of the clipped trace preview', () => {
    const runId = '_1zNgPZLWRkJnkyv_crze';
    const eventId = `${runId}:event:399`;
    const content = JSON.stringify({ status: 'accepted', blockingReason: null,
      evidence: ['Build passed', 'x'.repeat(900)], answer: '## Restored report\n\nFirst line\nSecond line' });
    const persisted: ChatMessage[] = JSON.parse(JSON.stringify([
      makeMsg({ id: 'prompt-report', role: 'user', content: 'Verify project', createdAt: 1 }),
      makeMsg({ id: `architecture:${runId}:text:${eventId}`, role: 'assistant',
        content: `### Finalizer\n\n${content}`, turnId: 'architecture-turn-report', promptMessageId: 'prompt-report', createdAt: 2 }),
      makeMsg({ id: 'architecture-rehydrate:report', role: 'assistant', content: '',
        turnId: 'architecture-turn-report', promptMessageId: 'prompt-report', createdAt: 3,
        architectureRun: { runId, schemaId: 'report-schema', status: 'completed', hostProjectionKind: 'workflow-envelope',
          trace: [{ speaker: 'finalizer', eventId, content: content.slice(0, 800) }], routeHops: [] } }),
    ]));
    const turns = buildTurnsFromHistory(persisted, 's1');
    render(<AgentTurnBubble turn={turns[0]!} renderedMessages={persisted} toolActivities={[]} />);
    const card = screen.getByTestId('architecture-final-answer');
    expect(card).toHaveTextContent('Restored report');
    expect(card).toHaveTextContent('First line');
    expect(card).toHaveTextContent('Second line');
    expect(card).not.toHaveTextContent('Only the saved excerpt');
    expect(card).not.toHaveTextContent('"status":');
    expect(screen.queryByTestId('workflow-trace-finalizer')).not.toBeInTheDocument();
  });

  it('REGRESSION: earlier workflow bubble keeps its own architecture run when a follow-up workflow starts', () => {
    mockMessages.push(
      makeMsg({
        id: 'arch-old',
        role: 'assistant',
        content: 'old workflow',
        architectureRun: {
          runId: 'run-old',
          schemaId: 'strategic-decision-council',
          status: 'completed',
          hostProjectionKind: 'workflow-envelope',
          finalArtifact: 'Old final answer',
          trace: [],
          routeHops: [],
        },
      }),
      makeMsg({
        id: 'arch-new',
        role: 'assistant',
        content: 'new workflow',
        architectureRun: {
          runId: 'run-new',
          schemaId: 'strategic-decision-council',
          status: 'running',
          hostProjectionKind: 'workflow-envelope',
          trace: [],
          routeHops: [],
        },
      }),
    );

    render(
      <>
        <AgentTurnBubble
          turn={{
            id: 'turn-old',
            sessionId: 's1',
            promptMessageId: 'user-old',
            turnKind: 'workflow-envelope',
            items: [{ kind: 'text', messageId: 'arch-old' }],
            done: true,
          }}
          toolActivities={[]}
        />
        <AgentTurnBubble
          turn={{
            id: 'turn-new',
            sessionId: 's1',
            promptMessageId: 'user-new',
            turnKind: 'workflow-envelope',
            items: [{ kind: 'text', messageId: 'arch-new' }],
            done: false,
          }}
          toolActivities={[]}
        />
      </>,
    );

    const finalAnswers = screen.getAllByTestId('architecture-final-answer');
    expect(finalAnswers).toHaveLength(1);
    expect(finalAnswers[0]).toHaveTextContent('Old final answer');
    expect(screen.getAllByText(/running/i).length).toBeGreaterThan(0);
  });

  it('does not hide a later live streaming answer even if an earlier completed answer exists', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-before-tool', content: 'Same final answer' }),
      makeMsg({
        id: 'msg-tool-host',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc-live', name: 'fs_read', args: { path: 'README.md' } }],
      }),
      makeMsg({ id: 'msg-after-tool', content: 'Same final answer', streaming: true }),
      makeMsg({ id: 'msg-tool-result', role: 'tool_result', content: '{"ok":true}', toolCallId: 'tc-live' }),
    );
    mockStreamingChunks = {
      'msg-after-tool': 'Same final answer with extra streamed detail',
    };

    render(
      <AgentTurnBubble
        turn={makeTurn([
          { kind: 'text', messageId: 'msg-before-tool' },
          { kind: 'tool', callId: 'tc-live' },
          { kind: 'text', messageId: 'msg-after-tool' },
        ], false)}
        toolActivities={[]}
      />,
    );

    const markdowns = screen.getAllByTestId('markdown-viewer');
    expect(markdowns).toHaveLength(2);
    expect(markdowns[0]).toHaveTextContent('Same final answer');
    expect(markdowns[1]).toHaveTextContent('Same final answer with extra streamed detail');
  });

  it('renders history tool call bubbles for tool_result messages', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-a', role: 'assistant', toolCalls: [{ id: 'tc-1', name: 'fs_read', args: {} }] }),
      makeMsg({ id: 'msg-t', role: 'tool_result', content: '{"ok":true}', toolCallId: 'tc-1' })
    );
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: 'tc-1' }])} toolActivities={[]} />);
    expect(screen.getByTestId('history-tool-fs_read')).toBeInTheDocument();
  });

  it('renders live tool activities not yet in messages', () => {
    mockMessages.push(makeMsg({ id: 'msg-a', role: 'assistant', content: 'Hello' }));
    const activities: ToolActivity[] = [
      { callId: 'tc-live', toolName: 'fs_write', args: {}, status: 'running', startedAt: Date.now() },
    ];
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: 'tc-live' }])} toolActivities={activities} />);
    expect(screen.getByTestId('live-tool-tc-live')).toBeInTheDocument();
  });

  it('renders a live CLI child bubble when the durable snapshot still reports running', () => {
    mockMessages.push(
      makeMsg({
        id: 'msg-a',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc-cli', name: 'spawn_cli_agent', args: { agentId: 'codex', prompt: 'Inspect repo' } }],
      }),
      makeMsg({
        id: 'msg-t',
        role: 'tool_result',
        toolCallId: 'tc-cli',
        content: JSON.stringify({
          childSessionId: 'cli-child-1',
          parentSessionId: 's1',
          agentId: 'codex',
          status: 'running',
          lastOutput: 'Scanning files...',
        }),
      }),
    );

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: 'tc-cli' }], false)} toolActivities={[]} />);

    expect(screen.getByTestId('live-tool-tc-cli')).toBeInTheDocument();
    expect(screen.queryByTestId('history-tool-spawn_cli_agent')).not.toBeInTheDocument();
  });

  it('skips live activities already present as tool_result messages', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-a', role: 'assistant', content: 'Hello' }),
      makeMsg({ id: 'msg-t', role: 'tool_result', content: '{"ok":true}', toolCallId: 'tc-1' })
    );
    const activities: ToolActivity[] = [
      { callId: 'tc-1', toolName: 'fs_write', args: {}, status: 'success', startedAt: Date.now(), finishedAt: Date.now() },
    ];
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: 'tc-1' }])} toolActivities={activities} />);
    expect(screen.queryByTestId('live-tool-tc-1')).not.toBeInTheDocument();
  });

  it('prefers terminal CLI snapshots over stale running activity in conversation history', () => {
    mockMessages.push(
      makeMsg({
        id: 'msg-a',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc-cli', name: 'spawn_cli_agent', args: { agentId: 'codex', prompt: 'Inspect repo' } }],
      }),
      makeMsg({
        id: 'msg-t',
        role: 'tool_result',
        toolCallId: 'tc-cli',
        content: JSON.stringify({
          childSessionId: 'cli-child-1',
          parentSessionId: 's1',
          agentId: 'codex',
          status: 'completed',
          lastOutput: 'done',
        }),
      }),
    );
    const activities: ToolActivity[] = [
      { callId: 'tc-cli', toolName: 'spawn_cli_agent', args: { agentId: 'codex', prompt: 'Inspect repo' }, status: 'running', startedAt: Date.now() },
    ];

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: 'tc-cli' }])} toolActivities={activities} />);

    expect(screen.queryByTestId('live-tool-tc-cli')).not.toBeInTheDocument();
    expect(screen.getByTestId('history-tool-spawn_cli_agent')).toBeInTheDocument();
  });

  it('prefers persisted cancelled CLI tool status over a stale running snapshot after reload', () => {
    mockMessages.push(
      makeMsg({
        id: 'msg-a',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc-cli', name: 'spawn_cli_agent', args: { agentId: 'codex', prompt: 'Inspect repo' } }],
      }),
      makeMsg({
        id: 'msg-t',
        role: 'tool_result',
        toolCallId: 'tc-cli',
        content: JSON.stringify({
          childSessionId: 'cli-child-1',
          parentSessionId: 's1',
          agentId: 'codex',
          status: 'running',
          toolResultStatus: 'cancelled',
          lastOutput: 'CLI agent stopped.',
        }),
      }),
    );

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: 'tc-cli' }])} toolActivities={[]} />);

    expect(screen.queryByTestId('live-tool-tc-cli')).not.toBeInTheDocument();
    expect(screen.getByTestId('history-tool-spawn_cli_agent')).toBeInTheDocument();
  });

  it.each([
    { items: [] },
    { items: [{ kind: 'text' as const, messageId: 'msg-1' }] },
  ])('keeps exactly one pending card without an empty assistant bubble ($items)', ({ items }) => {
    mockMessages.push(makeMsg({ id: 'msg-1', streaming: true, content: '' }));
    const view = (done: boolean) => {
      const turn = makeTurn(items, done);
      // Reproduce the observed caller state: the conversation already owns Pending.
      const liveTurnState = {
        sessionId: 's1', phase: done ? 'completed' as const : 'pending' as const,
        stoppable: !done, previewText: null, toolName: null, queuedDepth: 0,
        showPlaceholderBubble: !done, workflowActive: false,
      };
      return <>
        <AgentTurnBubble turn={turn} toolActivities={[]} />
        {liveTurnState.showPlaceholderBubble && <PendingAssistantBubble liveTurnState={liveTurnState} />}
      </>;
    };
    const { rerender } = render(view(false));
    expect(screen.getAllByTestId('pending-agent-bubble')).toHaveLength(1);
    expect(screen.getByText('Kalio is responding.')).toBeInTheDocument();
    expect(screen.queryByTestId('agent-turn-bubble')).not.toBeInTheDocument();
    expect(screen.queryByTestId('streaming-indicator')).not.toBeInTheDocument();
    expect(screen.queryByTestId('turn-loading-indicator')).not.toBeInTheDocument();
    rerender(view(true));
    expect(screen.queryByTestId('pending-agent-bubble')).not.toBeInTheDocument();
    expect(screen.queryByTestId('streaming-indicator')).not.toBeInTheDocument();
  });

  it('REGRESSION: hides streaming indicator after agent:done even if msg.streaming is still true', () => {
    // Scenario: backend sent agent:start, created a placeholder message,
    // but no chat:chunk ever arrived and no chat:complete was emitted.
    // Then agent:done fires, setting turn.done=true, but msg.streaming stays true.
    mockMessages.push(makeMsg({ id: 'msg-1', streaming: true, content: '' }));
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }], true)} toolActivities={[]} />);
    expect(screen.queryByTestId('streaming-indicator')).not.toBeInTheDocument();
  });

  it('REGRESSION: shows tool intent before any argument chars are streamed', () => {
    mockAgentStoreState.toolArgProgress = { toolName: 'raapp_create', totalChars: 0, charsPerSec: 0 };

    render(<AgentTurnBubble turn={makeTurn([], false)} toolActivities={[]} />);

    expect(screen.getByTestId('turn-loading-indicator')).toHaveTextContent('Preparing');
    expect(screen.getByTestId('turn-loading-indicator')).toHaveTextContent('raapp_create');
  });

  it('renders an architecture route timeline and opens the run canvas', () => {
    mockSessions = [
      { id: 's1', personaId: 'default', title: 'Main session', createdAt: 1, updatedAt: 1 },
      { id: 'branch-pragmatist', personaId: 'default', title: 'Pragmatist branch', kind: 'subagent', parentSessionId: 'arch-root', createdAt: 2, updatedAt: 2 },
    ];
    mockMessages.push(makeMsg({
      id: 'msg-arch',
      content: '### Finalizer',
      architectureRun: {
        runId: 'run-1',
        schemaId: 'strategic-decision-council',
        status: 'completed',
        finalArtifact: 'Final answer',
        trace: [
          {
            speaker: 'router',
            content: 'Dispatch to council branches',
            nodeId: 'router',
            nextNodeId: 'pragmatist',
          },
          {
            speaker: 'participant',
            content: 'Pragmatist branch result',
            nodeId: 'pragmatist',
            nextNodeId: 'router',
            stream: {
              streamGroupId: 'run-1',
              branchSessionId: 'branch-pragmatist',
              status: 'completed',
              chunkCount: 12,
              text: 'Pragmatist branch result',
            },
          },
          {
            speaker: 'participant',
            content: 'Shadow branch result',
            nodeId: 'shadow',
            nextNodeId: 'router',
          },
          {
            speaker: 'router',
            content: 'Merge council outputs',
            nodeId: 'router',
            nextNodeId: 'final-artifact',
            visitIndex: 2,
          },
          {
            speaker: 'finalizer',
            content: 'Final answer',
            nodeId: 'final-artifact',
          },
        ],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-arch' }])} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toHaveTextContent('strategic-decision-council');
    expect(screen.getByTestId('architecture-route-shell')).toHaveTextContent('Router');
    expect(screen.getByTestId('architecture-route-shell')).toHaveTextContent('Sub-agents');
    expect(screen.getByTestId('architecture-route-shell')).toHaveTextContent('Finalizer');
    expect(screen.getByTestId('architecture-route-parallel-agents')).toHaveTextContent('Pragmatist');
    expect(screen.getByTestId('architecture-route-parallel-agents')).toHaveTextContent('Shadow');
    expect(screen.getAllByTestId('architecture-route-router')).toHaveLength(2);
    expect(screen.getByTestId('architecture-route-finalizer')).toHaveTextContent('Final answer');
    expect(screen.getByTestId('architecture-final-answer')).toHaveTextContent('Final answer');

    fireEvent.click(screen.getByTestId('open-architecture-run-canvas'));

    expect(mockAgentStoreState.setCanvasFocus).toHaveBeenCalledWith({
      kind: 'architecture-run',
      runId: 'run-1',
    });

    fireEvent.click(screen.getAllByTestId('architecture-route-agent')[0]);

    expect(mockAgentStoreState.setCanvasFocus).toHaveBeenLastCalledWith({
      kind: 'architecture-branch',
      sessionId: 'branch-pragmatist',
    });
  });

  it('keeps architecture sub-agent tool calls collapsed into the route timeline', () => {
    mockMessages.push(
      makeMsg({
        id: 'msg-arch',
        content: '### Finalizer',
        toolCalls: [{ id: 'tc-subagent', name: 'run_subagent', args: { nodeId: 'pragmatist' } }],
        architectureRun: {
          runId: 'run-1',
          schemaId: 'strategic-decision-council',
          status: 'completed',
          trace: [
            {
              speaker: 'router',
              content: 'Dispatch to council branches',
              nodeId: 'router',
              nextNodeId: 'pragmatist',
            },
            {
              speaker: 'participant',
              content: 'Pragmatist branch result',
              nodeId: 'pragmatist',
              nextNodeId: 'router',
              stream: {
                streamGroupId: 'run-1',
                branchSessionId: 'branch-pragmatist',
                status: 'completed',
                chunkCount: 12,
                text: 'Pragmatist branch result',
              },
            },
          ],
          routeHops: [],
        },
      }),
      makeMsg({
        id: 'tool-subagent',
        role: 'tool_result',
        toolCallId: 'tc-subagent',
        content: JSON.stringify({
          childSessionId: 'branch-pragmatist',
          parentSessionId: 's1',
          vfsMode: 'isolated',
          vfsSessionId: 'branch-pragmatist',
          copiedFiles: [],
          result: 'Pragmatist branch result',
          taskId: 'task-1',
          durationMs: 100,
        }),
      }),
    );

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-arch' }, { kind: 'tool', callId: 'tc-subagent' }])} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toHaveTextContent('Router -> Pragmatist');
    expect(screen.getByTestId('architecture-route-agent')).toHaveTextContent('Pragmatist branch result');
    expect(screen.queryByTestId('history-tool-run_subagent')).not.toBeInTheDocument();
  });

  it('does not open a synthetic architecture branch session that is missing from the session store', () => {
    mockMessages.push(
      makeMsg({
        id: 'msg-arch-missing',
        content: '### Finalizer',
        architectureRun: {
          runId: 'run-missing',
          schemaId: 'strategic-decision-council',
          status: 'running',
          trace: [
            {
              speaker: 'participant',
              content: 'Pending analyst branch',
              eventId: 'event-analyst',
              nodeId: 'analyst',
              nextNodeId: 'router',
              stream: {
                streamGroupId: 'run-missing',
                branchSessionId: 'arch-run-missing-analyst',
                status: 'started',
                chunkCount: 0,
                text: '',
              },
            },
          ],
          routeHops: [],
        },
      }),
    );

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-arch-missing' }])} toolActivities={[]} />);

    fireEvent.click(screen.getByTestId('architecture-route-agent'));

    expect(mockAgentStoreState.setCanvasFocus).toHaveBeenCalledWith({
      kind: 'architecture-run',
      runId: 'run-missing',
      eventId: 'event-analyst',
      nodeId: 'analyst',
    });
    expect(mockAgentStoreState.setCanvasFocus).not.toHaveBeenCalledWith({
      kind: 'architecture-branch',
      sessionId: 'arch-run-missing-analyst',
    });
  });

  it('does not open an untouched placeholder architecture branch that only exists as a precreated session row', () => {
    mockSessions = [
      { id: 's1', personaId: 'default', title: 'Main session', createdAt: 1, updatedAt: 1 },
      {
        id: 'arch-run-live-analyst',
        personaId: 'web-research',
        title: 'Strategic Decision Council: Analyst',
        kind: 'subagent',
        parentSessionId: 'arch-run-live-root',
        createdAt: 2,
        updatedAt: 2,
        runtimeContext: {
          runtimeKind: 'agent-flow-branch',
          architectureSlotId: 'analyst',
          architectureContext: {
            architectureRunId: 'run-live',
            roleSlotId: 'analyst',
            roleSlotType: 'participant',
            displayLabel: 'Analyst',
          },
        },
      },
    ];
    mockMessages.push(
      makeMsg({
        id: 'msg-arch-placeholder',
        content: '### Finalizer',
        architectureRun: {
          runId: 'run-live',
          schemaId: 'strategic-decision-council',
          status: 'running',
          trace: [],
          routeHops: [],
          graphNodes: [
            { id: 'analyst', label: 'Analyst', kind: 'role', status: 'pending', eventIds: [] },
          ],
          graphEdges: [],
        } as NonNullable<ChatMessage['architectureRun']> & {
          graphNodes: Array<{ id: string; label: string; kind: 'role'; status: 'pending'; eventIds: string[] }>;
          graphEdges: [];
        },
      }),
    );

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-arch-placeholder' }])} toolActivities={[]} />);

    fireEvent.click(screen.getByTestId('architecture-route-agent'));

    expect(mockAgentStoreState.setCanvasFocus).toHaveBeenCalledWith({
      kind: 'architecture-run',
      runId: 'run-live',
      eventId: undefined,
      nodeId: 'analyst',
    });
    expect(mockAgentStoreState.setCanvasFocus).not.toHaveBeenCalledWith({
      kind: 'architecture-branch',
      sessionId: 'arch-run-live-analyst',
    });
  });

  it('does not mark reconstructed in-flight architecture runs as completed', () => {
    mockMessages.push(
      makeMsg({
        id: 'assistant-tools',
        role: 'assistant',
        content: '',
        toolCalls: [{
          id: 'architecture:run-1:event-pragmatist',
          name: 'run_subagent',
          args: {
            architectureRunId: 'run-1',
            nodeId: 'pragmatist',
            roleSlotId: 'pragmatist',
            childSessionId: 'branch-pragmatist',
          },
        }],
      }),
      makeMsg({
        id: 'tool-pragmatist',
        role: 'tool_result',
        content: JSON.stringify({
          result: 'Pragmatist branch answer',
          taskId: 'event-pragmatist',
          childSessionId: 'branch-pragmatist',
          parentSessionId: 's1',
          vfsMode: 'shared',
          vfsSessionId: 's1',
          copiedFiles: [],
          durationMs: 0,
        }),
        toolCallId: 'architecture:run-1:event-pragmatist',
      }),
    );

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'tool', callId: 'architecture:run-1:event-pragmatist' }], false)} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toHaveTextContent('running / 1 graph steps');
    expect(screen.getByTestId('architecture-run-timeline')).not.toHaveTextContent('completed / 1 graph steps');
  });

  it('does not hide markdown router prose without typed architecture metadata', () => {
    mockMessages.push(
      makeMsg({
        id: 'router-prose',
        role: 'assistant',
        content: '### Router\n\nThis is user-facing markdown, not typed runtime state.',
      }),
      makeMsg({
        id: 'assistant-tools',
        role: 'assistant',
        content: '',
        toolCalls: [{
          id: 'architecture:run-1:event-pragmatist',
          name: 'run_subagent',
          args: {
            architectureRunId: 'run-1',
            nodeId: 'pragmatist',
            roleSlotId: 'pragmatist',
            childSessionId: 'branch-pragmatist',
          },
        }],
      }),
      makeMsg({
        id: 'tool-pragmatist',
        role: 'tool_result',
        content: JSON.stringify({
          result: 'Pragmatist branch answer',
          taskId: 'event-pragmatist',
          childSessionId: 'branch-pragmatist',
          parentSessionId: 's1',
          vfsMode: 'shared',
          vfsSessionId: 's1',
          copiedFiles: [],
          durationMs: 0,
        }),
        toolCallId: 'architecture:run-1:event-pragmatist',
      }),
    );

    render(<AgentTurnBubble turn={makeTurn([
      { kind: 'text', messageId: 'router-prose' },
      { kind: 'tool', callId: 'architecture:run-1:event-pragmatist' },
    ])} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toBeInTheDocument();
    expect(screen.getByTestId('markdown-viewer')).toHaveTextContent('This is user-facing markdown, not typed runtime state.');
  });

  it('hides duplicate router and finalizer markdown when the route timeline is present', () => {
    mockMessages.push(makeMsg({
      id: 'router-msg',
      content: '### Router\n\nVerbose router body',
      architectureRun: {
        runId: 'run-1',
        schemaId: 'strategic-decision-council',
        status: 'completed',
        finalArtifact: 'Compact final body',
        trace: [
          {
            speaker: 'router',
            content: 'Compact router body',
            nodeId: 'router',
            nextNodeId: 'final-artifact',
          },
          {
            speaker: 'finalizer',
            content: 'Compact final body',
            nodeId: 'final-artifact',
          },
        ],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'router-msg' }])} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toBeInTheDocument();
    expect(screen.queryByText('Verbose router body')).not.toBeInTheDocument();
    expect(screen.getByTestId('architecture-final-answer')).toHaveTextContent('Compact final body');
  });

  it('T-14: keeps a historical router pause above the final answer of a completed run', () => {
    mockMessages.push(makeMsg({ id: 'pause-msg', content: '### Router\n\nDesigner paused for human input.' }));
    mockMessages.push(makeMsg({
      id: 'final-msg',
      content: '### Finalizer\n\nThe landing page is built.',
      architectureRun: {
        runId: 'run-1', schemaId: 'lab-accessibility-sprint', status: 'completed', finalArtifact: 'The landing page is built.',
        trace: [
          { speaker: 'router', content: 'Designer paused for human input.', nodeId: 'designer' },
          { speaker: 'finalizer', content: 'The landing page is built.', nodeId: 'final-artifact' },
        ],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'pause-msg' }, { kind: 'text', messageId: 'final-msg' }])} toolActivities={[]} />);

    const pause = screen.getByTestId('workflow-trace-router');
    const finalAnswer = screen.getByTestId('architecture-final-answer');
    expect(pause).toHaveTextContent('Designer paused for human input.');
    expect(pause.compareDocumentPosition(finalAnswer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('T-14: renders the final answer once when a run stop follows the finalizer', () => {
    mockMessages.push(makeMsg({ id: 'final-msg', content: '### Finalizer\n\nThe landing page is built.' }));
    mockMessages.push(makeMsg({
      id: 'stop-msg',
      content: '### Run stopped\n\nStatus: stopped',
      architectureRun: {
        runId: 'run-1', schemaId: 'lab-accessibility-sprint', status: 'cancelled', finalArtifact: 'The landing page is built.',
        trace: [{ speaker: 'finalizer', content: 'The landing page is built.', nodeId: 'final-artifact' }],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'final-msg' }, { kind: 'text', messageId: 'stop-msg' }])} toolActivities={[]} />);

    expect(screen.getAllByTestId('architecture-final-answer')).toHaveLength(1);
    expect(screen.getByTestId('architecture-final-answer')).toHaveTextContent('The landing page is built.');
    expect(screen.queryByTestId('workflow-trace-finalizer')).not.toBeInTheDocument();
  });

  it('T-14: hides the current router pause while the run waits (the timeline shows the wait)', () => {
    mockMessages.push(makeMsg({
      id: 'pause-msg',
      content: '### Router\n\nDesigner paused for human input.',
      architectureRun: {
        runId: 'run-1', schemaId: 'lab-accessibility-sprint', status: 'running',
        trace: [{ speaker: 'router', content: 'Designer paused for human input.', nodeId: 'designer' }],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'pause-msg' }], false)} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toBeInTheDocument();
    expect(screen.queryByTestId('workflow-trace-router')).not.toBeInTheDocument();
    expect(screen.queryByTestId('architecture-final-answer')).not.toBeInTheDocument();
  });

  it('hides architecture fallback summary text when the route timeline is present', () => {
    mockMessages.push(makeMsg({
      id: 'summary-msg',
      content: 'Architecture run completed: strategic-decision-council\n\nExecution trace:\n1. router -> pragmatist: routed\n\nExecuted route:\n- parallel: start -> pragmatist',
      architectureRun: {
        runId: 'run-summary',
        schemaId: 'strategic-decision-council',
        status: 'completed',
        trace: [
          {
            speaker: 'router',
            content: 'Routed to pragmatist',
            nodeId: 'router',
            nextNodeId: 'pragmatist',
          },
        ],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'summary-msg' }])} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toBeInTheDocument();
    expect(screen.queryByText(/Architecture run completed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Execution trace/)).not.toBeInTheDocument();
    expect(screen.getByTestId('architecture-route-router')).toHaveTextContent('Routed to pragmatist');
  });

  it('renders the finalizer trace as final answer when finalArtifact metadata is missing', () => {
    mockMessages.push(makeMsg({
      id: 'finalizer-msg',
      content: '### Finalizer\n\nVerbose duplicated body',
      architectureRun: {
        runId: 'run-1',
        schemaId: 'strategic-decision-council',
        status: 'completed',
        trace: [
          {
            speaker: 'router',
            content: 'Router merged branches',
            nodeId: 'router',
            nextNodeId: 'final-artifact',
          },
          {
            speaker: 'finalizer',
            content: 'Trace final answer survives metadata drift',
            nodeId: 'final-artifact',
          },
        ],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'finalizer-msg' }])} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toBeInTheDocument();
    expect(screen.queryByText('Verbose duplicated body')).not.toBeInTheDocument();
    expect(screen.getByTestId('architecture-final-answer')).toHaveTextContent('Trace final answer survives metadata drift');
  });

  it('renders a partial architecture route without a premature finalizer stage', () => {
    mockMessages.push(makeMsg({
      id: 'msg-partial-arch',
      content: '### Router',
      architectureRun: {
        runId: 'run-partial',
        schemaId: 'strategic-decision-council',
        status: 'running',
        trace: [
          {
            speaker: 'router',
            content: 'Dispatch started',
            nodeId: 'router',
            nextNodeId: 'pragmatist',
          },
          {
            speaker: 'participant',
            content: 'Pragmatist is streaming',
            nodeId: 'pragmatist',
            nextNodeId: 'router',
            stream: {
              streamGroupId: 'run-partial',
              branchSessionId: 'branch-pragmatist',
              status: 'streaming',
              chunkCount: 3,
              text: 'Pragmatist is streaming',
            },
          },
        ],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-partial-arch' }], false)} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toHaveTextContent('running / 2 graph steps');
    expect(screen.getByTestId('architecture-route-agent')).toHaveTextContent('Branch is producing its role-specific response.');
    expect(screen.queryByTestId('architecture-route-finalizer')).not.toBeInTheDocument();
  });

  it('does not render a planned graph artifact as an active finalizer without typed event evidence', () => {
    mockMessages.push(makeMsg({
      id: 'msg-planned-finalizer',
      content: '### Router',
      architectureRun: {
        runId: 'run-planned-finalizer',
        schemaId: 'lab-bug-hunter',
        status: 'running',
        trace: [
          {
            speaker: 'router',
            content: 'Route to backend first.',
            nodeId: 'orchestrator',
            nextNodeId: 'backend-1',
            eventId: 'event-router-started',
          },
        ],
        routeHops: [],
        graphNodes: [
          { id: 'orchestrator', label: 'Orchestrator', kind: 'router', status: 'running', eventIds: ['event-router-started'] },
          { id: 'backend-1', label: 'Backend', kind: 'role', status: 'pending', eventIds: [] },
          { id: 'final-artifact', label: 'Finalizer', kind: 'artifact', status: 'running', eventIds: [] },
        ],
        graphEdges: [
          { id: 'orchestrator-backend', fromNodeId: 'orchestrator', toNodeId: 'backend-1' },
          { id: 'backend-final', fromNodeId: 'backend-1', toNodeId: 'final-artifact' },
        ],
      } as NonNullable<ChatMessage['architectureRun']>,
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-planned-finalizer' }], false)} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-run-timeline')).toHaveTextContent('running');
    expect(screen.getByTestId('architecture-route-router')).toHaveTextContent('Orchestrator');
    expect(screen.queryByTestId('architecture-route-finalizer')).not.toBeInTheDocument();
  });

  it('renders a sequential router chain without collapsing agents into a parallel group', () => {
    mockMessages.push(makeMsg({
      id: 'msg-sequential-arch',
      content: '### Finalizer',
      architectureRun: {
        runId: 'run-sequential',
        schemaId: 'qa-route-hops',
        status: 'completed',
        trace: [
          {
            speaker: 'router',
            content: 'Route to first reviewer',
            nodeId: 'router-entry',
            nextNodeId: 'agent-one',
          },
          {
            speaker: 'participant',
            content: 'Agent one reviewed the prompt',
            nodeId: 'agent-one',
            nextNodeId: 'router-check',
            stream: {
              streamGroupId: 'run-sequential',
              branchSessionId: 'branch-agent-one',
              status: 'completed',
              chunkCount: 8,
              text: 'Agent one reviewed the prompt',
            },
          },
          {
            speaker: 'router',
            content: 'Route to second reviewer',
            nodeId: 'router-check',
            nextNodeId: 'agent-two',
          },
          {
            speaker: 'participant',
            content: 'Agent two validated the result',
            nodeId: 'agent-two',
            nextNodeId: 'router-final',
            stream: {
              streamGroupId: 'run-sequential',
              branchSessionId: 'branch-agent-two',
              status: 'completed',
              chunkCount: 9,
              text: 'Agent two validated the result',
            },
          },
          {
            speaker: 'router',
            content: 'Route to final answer',
            nodeId: 'router-final',
            nextNodeId: 'final-artifact',
          },
          {
            speaker: 'finalizer',
            content: 'Final routed answer',
            nodeId: 'final-artifact',
          },
        ],
        routeHops: [],
      },
    }));

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-sequential-arch' }])} toolActivities={[]} />);

    expect(screen.getByTestId('architecture-route-shell')).toHaveTextContent('Router -> Agent One -> Router -> Agent Two -> Router -> Finalizer');
    expect(screen.queryByTestId('architecture-route-parallel-agents')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('architecture-route-agent')).toHaveLength(2);
    expect(screen.getAllByTestId('architecture-route-router')).toHaveLength(3);
    expect(screen.getByTestId('architecture-route-finalizer')).toHaveTextContent('Final routed answer');
  });
});

// ── REGRESSION: multi-turn quiz ordering ────────────────────────────────────

describe('REGRESSION: multi-turn quiz — tool chip ordering preserved', () => {
  function makeToolResult(id: string, callId: string): ChatMessage {
    return makeMsg({ id, role: 'tool_result', content: '{"type":"gui"}', toolCallId: callId });
  }

  it('renders 3 sequential run_raapp chips in correct order with answeredCallIds', () => {
    mockMessages.push(
      makeMsg({ id: 'a1', role: 'assistant', toolCalls: [{ id: 'tc-1', name: 'list_raapps', args: {} }] }),
      makeToolResult('t1', 'tc-1'),
      makeMsg({ id: 'a2', role: 'assistant', toolCalls: [{ id: 'tc-2', name: 'run_raapp', args: {} }] }),
      makeToolResult('t2', 'tc-2'),
      makeMsg({ id: 'a3', role: 'assistant', toolCalls: [{ id: 'tc-3', name: 'run_raapp', args: {} }] }),
      makeToolResult('t3', 'tc-3')
    );
    const answeredCallIds = new Set(['tc-2']);

    render(
      <AgentTurnBubble
        turn={makeTurn([
          { kind: 'text', messageId: 'a1' },
          { kind: 'tool', callId: 'tc-1' },
          { kind: 'text', messageId: 'a2' },
          { kind: 'tool', callId: 'tc-2' },
          { kind: 'text', messageId: 'a3' },
          { kind: 'tool', callId: 'tc-3' },
        ])}
        toolActivities={[]}
        answeredCallIds={answeredCallIds}
      />,
    );

    const chips = screen.getAllByTestId(/^history-tool-/);
    expect(chips).toHaveLength(3);
    expect(chips[0]).toHaveAttribute('data-testid', 'history-tool-list_raapps');
    expect(chips[1]).toHaveAttribute('data-testid', 'history-tool-run_raapp');
    expect(chips[2]).toHaveAttribute('data-testid', 'history-tool-run_raapp');

    // tc-2 answered, tc-3 not yet
    expect(chips[1]).toHaveAttribute('data-answered', 'true');
    expect(chips[2]).toHaveAttribute('data-answered', 'false');
  });

  it('renders 10 sequential run_raapp chips in order without duplication', () => {
    const items: AgentTurnItem[] = [];
    for (let i = 1; i <= 10; i++) {
      mockMessages.push(
        makeMsg({ id: `a${i}`, role: 'assistant', toolCalls: [{ id: `tc-${i}`, name: 'run_raapp', args: {} }] }),
        makeToolResult(`t${i}`, `tc-${i}`)
      );
      items.push({ kind: 'text', messageId: `a${i}` }, { kind: 'tool', callId: `tc-${i}` });
    }

    render(
      <AgentTurnBubble
        turn={makeTurn(items)}
        toolActivities={[]}
        answeredCallIds={new Set(['tc-1', 'tc-2', 'tc-3', 'tc-4', 'tc-5', 'tc-6', 'tc-7', 'tc-8', 'tc-9'])}
      />,
    );

    const chips = screen.getAllByTestId('history-tool-run_raapp');
    expect(chips).toHaveLength(10);

    chips.slice(0, 9).forEach((chip) => expect(chip).toHaveAttribute('data-answered', 'true'));
    expect(chips[9]).toHaveAttribute('data-answered', 'false');
  });

  it('non-last turn gets toolActivities=[] — no live chips in history turns', () => {
    mockMessages.push(
      makeMsg({ id: 'a1', role: 'assistant', toolCalls: [{ id: 'tc-1', name: 'run_raapp', args: {} }] }),
      makeToolResult('t1', 'tc-1')
    );
    const liveActivities = [
      { callId: 'tc-live', toolName: 'run_raapp', args: {}, status: 'running' as const, startedAt: Date.now() },
    ];

    render(
      <AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'a1' }, { kind: 'tool', callId: 'tc-1' }])} toolActivities={[]} answeredCallIds={new Set()} />
    );
    expect(screen.queryByTestId('live-tool-tc-live')).not.toBeInTheDocument();

    render(
      <AgentTurnBubble turn={makeTurn([{ kind: 'tool', callId: 'tc-live' }])} toolActivities={liveActivities} answeredCallIds={new Set()} />
    );
    expect(screen.getByTestId('live-tool-tc-live')).toBeInTheDocument();
  });

  it('live activity already resolved in messages does not render as live chip', () => {
    mockMessages.push(
      makeMsg({ id: 'a1', role: 'assistant', toolCalls: [{ id: 'tc-resolved', name: 'run_raapp', args: {} }] }),
      makeToolResult('t1', 'tc-resolved')
    );
    const activities = [
      { callId: 'tc-resolved', toolName: 'run_raapp', args: {}, status: 'success' as const, startedAt: Date.now(), finishedAt: Date.now() },
    ];

    render(
      <AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'a1' }, { kind: 'tool', callId: 'tc-resolved' }])} toolActivities={activities} answeredCallIds={new Set()} />
    );

    expect(screen.queryByTestId('live-tool-tc-resolved')).not.toBeInTheDocument();
    expect(screen.getByTestId('history-tool-run_raapp')).toBeInTheDocument();
  });

  it('tool_result without matching toolCalls renders inline after its assistant (streaming placeholder case)', () => {
    mockMessages.push(
      makeMsg({ id: 'assistant-1', role: 'assistant', content: 'First response' }),
      makeMsg({ id: 'tool-1', role: 'tool_result', content: '{"result":1}', toolCallId: 'call-1' }),
      makeMsg({ id: 'assistant-2', role: 'assistant', content: 'Second response' }),
      makeMsg({ id: 'tool-2', role: 'tool_result', content: '{"result":2}', toolCallId: 'call-2' })
    );

    render(
      <AgentTurnBubble turn={makeTurn([
        { kind: 'text', messageId: 'assistant-1' },
        { kind: 'tool', callId: 'call-1' },
        { kind: 'text', messageId: 'assistant-2' },
        { kind: 'tool', callId: 'call-2' },
      ])} toolActivities={[]} answeredCallIds={new Set()} />
    );

    const markdowns = screen.getAllByTestId('markdown-viewer');
    expect(markdowns).toHaveLength(2);
    expect(markdowns[0]).toHaveTextContent('First response');
    expect(markdowns[1]).toHaveTextContent('Second response');

    const chips = screen.getAllByTestId(/^history-tool-/);
    expect(chips).toHaveLength(2);
  });
});

// ── REGRESSION tests (bugs reported via screenshot) ─────────────────────────

describe('REGRESSION: tool chip shows resolved name, not raw call ID', () => {
  it('uses callIdToName from agentStore when msg.toolCalls is absent', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-a', role: 'assistant', content: '' }),
      makeMsg({ id: 'msg-t', role: 'tool_result', content: '{"ok":true}', toolCallId: KNOWN_CALL_ID })
    );
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: KNOWN_CALL_ID }])} toolActivities={[]} />);

    expect(screen.getByTestId('history-tool-raapp_create')).toBeInTheDocument();
    expect(screen.queryByTestId(`history-tool-${KNOWN_CALL_ID}`)).not.toBeInTheDocument();
  });

  it('msg.toolCalls takes precedence over callIdToName (DB-loaded turn)', () => {
    mockMessages.push(
      makeMsg({
        id: 'msg-a',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: KNOWN_CALL_ID, name: 'run_raapp', args: {} }],
      }),
      makeMsg({ id: 'msg-t', role: 'tool_result', content: '{"ok":true}', toolCallId: KNOWN_CALL_ID })
    );
    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: KNOWN_CALL_ID }])} toolActivities={[]} />);

    expect(screen.getByTestId('history-tool-run_raapp')).toBeInTheDocument();
  });
});

describe('REGRESSION: RA-App freezes after user answers', () => {
  const RAAPP_CALL_ID = 'call_raapp_99';

  it('passes isAnswered=false when callId not in answeredCallIds', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-a', role: 'assistant', toolCalls: [{ id: RAAPP_CALL_ID, name: 'raapp_create', args: {} }] }),
      makeMsg({ id: 'msg-t', role: 'tool_result', content: '{}', toolCallId: RAAPP_CALL_ID })
    );
    render(
      <AgentTurnBubble
        turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: RAAPP_CALL_ID }])}
        toolActivities={[]}
        answeredCallIds={new Set()}
      />,
    );

    const chip = screen.getByTestId('history-tool-raapp_create');
    expect(chip.getAttribute('data-answered')).toBe('false');
    expect(screen.queryByText('Interactive app — answer submitted')).not.toBeInTheDocument();
  });

  it('passes isAnswered=true and shows freeze text when callId is in answeredCallIds', () => {
    mockMessages.push(
      makeMsg({ id: 'msg-a', role: 'assistant', toolCalls: [{ id: RAAPP_CALL_ID, name: 'raapp_create', args: {} }] }),
      makeMsg({ id: 'msg-t', role: 'tool_result', content: '{}', toolCallId: RAAPP_CALL_ID })
    );
    render(
      <AgentTurnBubble
        turn={makeTurn([{ kind: 'text', messageId: 'msg-a' }, { kind: 'tool', callId: RAAPP_CALL_ID }])}
        toolActivities={[]}
        answeredCallIds={new Set([RAAPP_CALL_ID])}
      />,
    );

    const chip = screen.getByTestId('history-tool-raapp_create');
    expect(chip.getAttribute('data-answered')).toBe('true');
    expect(screen.getByText('Interactive app — answer submitted')).toBeInTheDocument();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// turn.error indicator
// ─────────────────────────────────────────────────────────────────────────────

describe('turn.error indicator', () => {
  it('renders turn-error-indicator when turn.error is set', () => {
    const turn: AgentTurn = {
      ...makeTurn([{ kind: 'text', messageId: 'msg-1' }], true),
      error: { code: 'INTERRUPTED', message: 'Turn interrupted by user' },
    };
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Partial answer' }));
    render(<AgentTurnBubble turn={turn} toolActivities={[]} />);
    expect(screen.getByTestId('turn-error-indicator')).toBeInTheDocument();
    expect(screen.getByText('Interrupted')).toBeInTheDocument();
  });

  it('renders MAX_ITERATIONS_REACHED label', () => {
    const turn: AgentTurn = {
      ...makeTurn([{ kind: 'text', messageId: 'msg-1' }], true),
      error: { code: 'MAX_ITERATIONS_REACHED', message: 'Agent loop exceeded 8 iterations' },
    };
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Some content' }));
    render(<AgentTurnBubble turn={turn} toolActivities={[]} />);
    expect(screen.getByTestId('turn-error-indicator')).toBeInTheDocument();
    expect(screen.getByText('Reached iteration limit')).toBeInTheDocument();
  });

  it('does not render turn-error-indicator when turn.error is undefined', () => {
    const turn = makeTurn([{ kind: 'text', messageId: 'msg-1' }], true);
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Full answer' }));
    render(<AgentTurnBubble turn={turn} toolActivities={[]} />);
    expect(screen.queryByTestId('turn-error-indicator')).not.toBeInTheDocument();
  });
});

describe('budget approval HITL', () => {
  it('renders budget approval actions for an active turn', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Working...' }));
    mockAgentStoreState.pendingBudgetApprovals = {
      s1: [{
        requestId: 'budget-1',
        sessionId: 's1',
        currentLimit: 60,
        usedIterations: 60,
      }],
    };

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }], false)} toolActivities={[]} />);

    expect(screen.getByTestId('turn-budget-approval')).toHaveTextContent('Agent reached tool loop limit 60/60');
    expect(screen.getByRole('button', { name: 'Block' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+10' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlimited' })).toBeInTheDocument();
  });

  it('renders budget approval actions for a hydrated turn even when the local turn is marked done', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Tool result persisted.' }));
    mockAgentStoreState.pendingBudgetApprovals = {
      s1: [{
        requestId: 'budget-1',
        sessionId: 's1',
        currentLimit: 1,
        usedIterations: 1,
      }],
    };

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }], true)} toolActivities={[]} />);

    expect(screen.getByTestId('turn-budget-approval')).toHaveTextContent('Agent reached tool loop limit 1/1');
    expect(screen.getByRole('button', { name: '+10' })).toBeInTheDocument();
  });

  it('submits an incremental budget approval only once and clears local pending state', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Working...' }));
    mockAgentStoreState.pendingBudgetApprovals = {
      s1: [{
        requestId: 'budget-1',
        sessionId: 's1',
        currentLimit: 60,
        usedIterations: 60,
      }],
    };

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }], false)} toolActivities={[]} />);

    const plusTen = screen.getByRole('button', { name: '+10' });
    fireEvent.click(plusTen);
    fireEvent.click(plusTen);

    expect(eventBus.approveAgentBudget).toHaveBeenCalledWith({
      requestId: 'budget-1',
      sessionId: 's1',
      decision: 'allow_ten',
    });
    expect(eventBus.approveAgentBudget).toHaveBeenCalledTimes(1);
    expect(plusTen).toBeDisabled();
    expect(mockAgentStoreState.removePendingBudgetApproval).toHaveBeenCalledWith('s1', 'budget-1');
  });

  it('submits unlimited budget approval once and clears local pending state', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Working...' }));
    mockAgentStoreState.pendingBudgetApprovals = {
      s1: [{
        requestId: 'budget-1',
        sessionId: 's1',
        currentLimit: 60,
        usedIterations: 60,
      }],
    };

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }], false)} toolActivities={[]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Unlimited' }));
    expect(eventBus.approveAgentBudget).toHaveBeenCalledWith({
      requestId: 'budget-1',
      sessionId: 's1',
      decision: 'allow_unlimited',
    });
    expect(screen.getByRole('button', { name: '+1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Unlimited' })).toBeDisabled();
    expect(mockAgentStoreState.removePendingBudgetApproval).toHaveBeenCalledWith('s1', 'budget-1');
  });

  it('blocks the extra budget request and clears local pending state', () => {
    mockMessages.push(makeMsg({ id: 'msg-1', content: 'Working...' }));
    mockAgentStoreState.pendingBudgetApprovals = {
      s1: [{
        requestId: 'budget-1',
        sessionId: 's1',
        currentLimit: 60,
        usedIterations: 60,
      }],
    };

    render(<AgentTurnBubble turn={makeTurn([{ kind: 'text', messageId: 'msg-1' }], false)} toolActivities={[]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Block' }));

    expect(eventBus.approveAgentBudget).toHaveBeenCalledWith({
      requestId: 'budget-1',
      sessionId: 's1',
      decision: 'block',
    });
    expect(mockAgentStoreState.removePendingBudgetApproval).toHaveBeenCalledWith('s1', 'budget-1');
  });
});
