import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatSession } from '@kalio/types';
import { useSessionStore } from '../../../store/sessionStore';

vi.mock('./ExecutionGraphView', () => ({
  ExecutionGraphView: () => <div data-testid="detail-view">detail</div>,
}));
vi.mock('./ExecutionGraphStoryBoard', () => ({
  ExecutionGraphStoryBoard: ({ runId, rootSessionId, modeSwitch }: { runId: string; rootSessionId?: string; modeSwitch: React.ReactNode }) => (
    <div data-testid="story-board" data-run-id={runId} data-root={rootSessionId ?? ''}>{modeSwitch}</div>
  ),
}));

import { EXECUTION_GRAPH_MODE_STORAGE_KEY, ExecutionGraphModeSwitch } from './ExecutionGraphModeSwitch';

function session(id: string, runId?: string): ChatSession {
  return {
    id,
    title: id,
    personaId: 'p',
    createdAt: 1,
    updatedAt: 1,
    ...(runId ? { runtimeContext: { runtimeKind: 'agent-flow-root', architectureContext: { architectureRunId: runId } } } : {}),
  } as ChatSession;
}

beforeEach(() => {
  window.localStorage.removeItem(EXECUTION_GRAPH_MODE_STORAGE_KEY);
});

afterEach(() => {
  useSessionStore.setState({ activeSessionId: null, sessions: [], sessionMessages: {} });
});

describe('ExecutionGraphModeSwitch', () => {
  it('keeps the Detail graph for plain chat sessions without offering Story', () => {
    useSessionStore.setState({ activeSessionId: 'chat-1', sessions: [session('chat-1')] });
    render(<ExecutionGraphModeSwitch />);
    expect(screen.getByTestId('detail-view')).toBeTruthy();
    expect(screen.queryByTestId('graph-mode-switch')).toBeNull();
  });

  it('defaults architecture runs to Story and persists the Detail choice', () => {
    useSessionStore.setState({ activeSessionId: 'arch-run-1-root', sessions: [session('arch-run-1-root', 'run-1')] });
    const { unmount } = render(<ExecutionGraphModeSwitch />);
    expect(screen.getByTestId('story-board').getAttribute('data-run-id')).toBe('run-1');

    fireEvent.click(screen.getByTestId('graph-mode-detail'));
    expect(screen.getByTestId('detail-view')).toBeTruthy();
    expect(window.localStorage.getItem(EXECUTION_GRAPH_MODE_STORAGE_KEY)).toBe('detail');
    unmount();

    render(<ExecutionGraphModeSwitch />);
    expect(screen.getByTestId('detail-view')).toBeTruthy();
    fireEvent.click(screen.getByTestId('graph-mode-story'));
    expect(screen.getByTestId('story-board')).toBeTruthy();
    expect(window.localStorage.getItem(EXECUTION_GRAPH_MODE_STORAGE_KEY)).toBe('story');
  });

  it('offers the Story of the latest run a host chat launched, letting the run record name the root', () => {
    const message = { id: 'm1', sessionId: 'host-1', role: 'assistant', content: '', createdAt: 1, architectureRun: { runId: 'run-9', schemaId: 's', status: 'completed', trace: [], routeHops: [] } } as ChatMessage;
    useSessionStore.setState({ activeSessionId: 'host-1', sessions: [session('host-1')], sessionMessages: { 'host-1': [message] } });
    render(<ExecutionGraphModeSwitch />);
    const board = screen.getByTestId('story-board');
    expect(board.getAttribute('data-run-id')).toBe('run-9');
    expect(board.getAttribute('data-root')).toBe('');
  });
});
