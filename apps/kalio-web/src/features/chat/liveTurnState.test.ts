import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import type { AgentTurn } from '../../store/sessionStore';
import { resolveLiveTurnState } from './liveTurnState';

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'message-1',
    sessionId: 'session-1',
    role: 'assistant',
    content: '',
    createdAt: 1,
    ...overrides,
  } as ChatMessage;
}

function turn(overrides: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id: 'turn-1',
    sessionId: 'session-1',
    items: [],
    done: false,
    ...overrides,
  };
}

describe('resolveLiveTurnState', () => {
  it('waits for approval rather than claiming a restored confirmation is running', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [],
      agentTurns: [],
      activeTurnId: null,
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [{
        callId: 'write-1',
        toolName: 'fs_write',
        args: {},
        sessionId: 'session-1',
        status: 'awaiting_confirmation',
        startedAt: 1,
      }],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('awaiting_confirmation');
    expect(state.toolName).toBe('fs_write');
    expect(state.stoppable).toBe(true);
    expect(state.showPlaceholderBubble).toBe(true);
  });

  it('returns pending and renders an optimistic placeholder before the first chunk', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({ id: 'user-1', role: 'user', content: 'Hello' })],
      agentTurns: [],
      activeTurnId: null,
      isStreaming: true,
      streamingSessionId: 'session-1',
      awaitingFirstChunk: true,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('pending');
    expect(state.stoppable).toBe(true);
    expect(state.showPlaceholderBubble).toBe(true);
  });

  it('switches to thinking when the session has a live thinking chunk', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({ id: 'assistant-1' })],
      agentTurns: [],
      activeTurnId: null,
      isStreaming: true,
      streamingSessionId: 'session-1',
      awaitingFirstChunk: false,
      hasActiveLoop: true,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: { 'assistant-1': 'Let me think.' },
      chunkSessionIds: { 'assistant-1': 'session-1' },
    });

    expect(state.phase).toBe('thinking');
    expect(state.previewText).toBe('Let me think.');
    expect(state.showPlaceholderBubble).toBe(false);
  });

  it('switches to streaming_text when the first visible answer chunk arrives', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({ id: 'assistant-1' })],
      agentTurns: [],
      activeTurnId: null,
      isStreaming: true,
      streamingSessionId: 'session-1',
      awaitingFirstChunk: false,
      hasActiveLoop: true,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: { 'assistant-1': 'Partial answer' },
      thinkingChunks: {},
      chunkSessionIds: { 'assistant-1': 'session-1' },
    });

    expect(state.phase).toBe('streaming_text');
    expect(state.previewText).toBe('Partial answer');
    expect(state.showPlaceholderBubble).toBe(false);
  });

  it('switches to running_tool when a session tool is active', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({ id: 'user-1', role: 'user', content: 'Read the repo' })],
      agentTurns: [],
      activeTurnId: null,
      isStreaming: true,
      streamingSessionId: 'session-1',
      awaitingFirstChunk: false,
      hasActiveLoop: true,
      queuedDepth: 0,
      activeToolActivities: [{
        callId: 'call-1',
        toolName: 'fs_read',
        args: {},
        sessionId: 'session-1',
        status: 'running',
        startedAt: 1,
      }],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('running_tool');
    expect(state.toolName).toBe('fs_read');
  });

  it('keeps the optimistic placeholder visible while the turn has only live tool activity', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({ id: 'user-1', role: 'user', content: 'Inspect the repo' })],
      agentTurns: [turn({ items: [{ kind: 'tool', callId: 'call-1' }] })],
      activeTurnId: 'turn-1',
      isStreaming: true,
      streamingSessionId: 'session-1',
      awaitingFirstChunk: false,
      hasActiveLoop: true,
      queuedDepth: 0,
      activeToolActivities: [{
        callId: 'call-1',
        toolName: 'fs_read',
        args: {},
        sessionId: 'session-1',
        status: 'running',
        startedAt: 1,
      }],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('running_tool');
    expect(state.showPlaceholderBubble).toBe(true);
  });

  it('hides the optimistic placeholder once an incomplete turn has visible items', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({ id: 'assistant-1' })],
      agentTurns: [turn({ items: [{ kind: 'text', messageId: 'assistant-1' }] })],
      activeTurnId: 'turn-1',
      isStreaming: true,
      streamingSessionId: 'session-1',
      awaitingFirstChunk: false,
      hasActiveLoop: true,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: { 'assistant-1': 'Visible text' },
      thinkingChunks: {},
      chunkSessionIds: { 'assistant-1': 'session-1' },
    });

    expect(state.phase).toBe('streaming_text');
    expect(state.showPlaceholderBubble).toBe(false);
  });

  it('returns idle when there is no live signal for the session', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [],
      agentTurns: [turn({ done: true })],
      activeTurnId: null,
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('idle');
    expect(state.stoppable).toBe(false);
    expect(state.showPlaceholderBubble).toBe(false);
  });

  it('does not treat a stale hydrated activeTurnId without runtime activity as a live turn', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [],
      agentTurns: [turn({ done: false })],
      activeTurnId: 'turn-1',
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('idle');
    expect(state.stoppable).toBe(false);
    expect(state.showPlaceholderBubble).toBe(false);
  });

  it('ignores streaming that belongs to another session', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-2',
      sessionMessages: [],
      agentTurns: [],
      activeTurnId: null,
      isStreaming: true,
      streamingSessionId: 'session-1',
      awaitingFirstChunk: false,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('idle');
    expect(state.showPlaceholderBubble).toBe(false);
  });

  it('keeps the placeholder visible for a running workflow envelope turn', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({
        id: 'assistant-1',
        architectureRun: {
          runId: 'run-1',
          schemaId: 'strategic-decision-council',
          status: 'running',
          trace: [],
          routeHops: [],
          hostProjectionKind: 'workflow-envelope',
        },
      })],
      agentTurns: [turn({
        turnKind: 'workflow-envelope',
        items: [{ kind: 'text', messageId: 'assistant-1' }],
        done: false,
      })],
      activeTurnId: 'turn-1',
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('pending');
    expect(state.workflowActive).toBe(true);
    expect(state.showPlaceholderBubble).toBe(true);
  });

  it('REGRESSION: stays stoppable when a history reload marks the turn done while the run is still running', () => {
    const resolve = (status: 'running' | 'completed') => resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({
        id: 'workflow-message',
        architectureRun: { runId: 'run-1', schemaId: 'coding_review', status, hostProjectionKind: 'workflow-envelope', trace: [] } as unknown as ChatMessage['architectureRun'],
      })],
      agentTurns: [turn({ turnKind: 'workflow-envelope', promptMessageId: 'prompt-1', done: true, items: [{ kind: 'text', messageId: 'workflow-message' }] })],
      activeTurnId: null,
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(resolve('running')).toMatchObject({ workflowActive: true, stoppable: true, phase: 'pending' });
    expect(resolve('completed')).toMatchObject({ workflowActive: false, stoppable: false, phase: 'idle' });
  });

  it('does not keep stop active for a terminal workflow envelope projection', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({
        id: 'assistant-1',
        architectureRun: {
          runId: 'run-1',
          schemaId: 'strategic-decision-council',
          status: 'cancelled',
          trace: [],
          routeHops: [],
          hostProjectionKind: 'workflow-envelope',
        },
      })],
      agentTurns: [turn({
        turnKind: 'workflow-envelope',
        items: [{ kind: 'text', messageId: 'assistant-1' }],
        done: false,
      })],
      activeTurnId: 'turn-1',
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: false,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('idle');
    expect(state.stoppable).toBe(false);
    expect(state.workflowActive).toBe(false);
    expect(state.showPlaceholderBubble).toBe(false);
  });

  it('lets a terminal workflow projection override a stale active loop signal', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [message({
        id: 'assistant-1',
        architectureRun: {
          runId: 'run-1',
          schemaId: 'strategic-decision-council',
          status: 'cancelled',
          trace: [],
          routeHops: [],
          hostProjectionKind: 'workflow-envelope',
        },
      })],
      agentTurns: [turn({
        turnKind: 'workflow-envelope',
        items: [{ kind: 'text', messageId: 'assistant-1' }],
        done: false,
      })],
      activeTurnId: 'turn-1',
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: true,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('idle');
    expect(state.stoppable).toBe(false);
    expect(state.workflowActive).toBe(false);
  });

  it('does not keep a stale pending workflow turn alive after the same prompt has a terminal projection', () => {
    const state = resolveLiveTurnState({
      sessionId: 'session-1',
      sessionMessages: [
        message({
          id: 'pending-message',
          content: 'Architecture run is starting.',
        }),
        message({
          id: 'completed-message',
          architectureRun: {
            runId: 'run-1',
            schemaId: 'strategic-decision-council',
            status: 'completed',
            trace: [],
            routeHops: [],
            hostProjectionKind: 'workflow-envelope',
          },
        }),
      ],
      agentTurns: [
        turn({
          id: 'architecture-turn-pending',
          promptMessageId: 'user-2',
          turnKind: 'workflow-envelope',
          items: [{ kind: 'text', messageId: 'pending-message' }],
          done: false,
        }),
        turn({
          id: 'architecture-turn-run-1',
          promptMessageId: 'user-2',
          turnKind: 'workflow-envelope',
          items: [{ kind: 'text', messageId: 'completed-message' }],
          done: true,
        }),
      ],
      activeTurnId: 'architecture-turn-pending',
      isStreaming: false,
      streamingSessionId: null,
      awaitingFirstChunk: false,
      hasActiveLoop: true,
      queuedDepth: 0,
      activeToolActivities: [],
      streamingChunks: {},
      thinkingChunks: {},
      chunkSessionIds: {},
    });

    expect(state.phase).toBe('idle');
    expect(state.stoppable).toBe(false);
    expect(state.workflowActive).toBe(false);
    expect(state.showPlaceholderBubble).toBe(false);
  });
});
