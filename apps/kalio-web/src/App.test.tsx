import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { App } from './App';
import { apiClient } from './services/apiClient';
import type { LLMConfigWithSource } from './features/settings/llm-panel.types';
import type { RuntimeActivitySnapshot, SessionRuntimeContext } from '@kalio/types';
import { writeReviewedRuntimeAttentionKeys } from './store/agentRuntimeAttentionNotice';

const CONFIG_WITH_API_KEY: LLMConfigWithSource = {
  provider: 'mock',
  model: 'test-model',
  baseUrl: 'http://localhost',
  apiKey: '',
  contextWindowSize: 32000,
  maxToolAttempts: 4,
  source: 'env',
};

const {
  setCanvasOpen,
  setBackendConfig,
  loadConversationSessions,
  loadRuntimeWatchlist,
  preloadRuntimeWatchSessionHistory,
  identifyWatchedSession,
  replaceBaselineWatchedSessions,
  resetSessionWatchConnectionEpoch,
  onReconnect,
  reconnectHandlers,
  agentStoreState,
  setActiveSession,
  setSessions,
  sessionStoreState,
} = vi.hoisted(() => ({
  setCanvasOpen: vi.fn(),
  setBackendConfig: vi.fn(),
  loadConversationSessions: vi.fn(),
  loadRuntimeWatchlist: vi.fn(),
  preloadRuntimeWatchSessionHistory: vi.fn().mockResolvedValue(undefined),
  identifyWatchedSession: vi.fn(),
  replaceBaselineWatchedSessions: vi.fn(),
  resetSessionWatchConnectionEpoch: vi.fn(),
  reconnectHandlers: [] as Array<() => void>,
  onReconnect: vi.fn((handler: () => void) => {
    reconnectHandlers.push(handler);
    return () => undefined;
  }),
  setActiveSession: vi.fn(),
  setSessions: vi.fn(),
  agentStoreState: {
    pendingConfirmations: {} as Record<string, unknown>,
    pendingBudgetApprovals: {} as Record<string, unknown>,
    runtimeActivitySnapshots: {} as Record<string, unknown>,
  },
  sessionStoreState: {
    sessions: [] as Array<{ id: string; updatedAt: number; title?: string; kind?: string; parentSessionId?: string; runtimeContext?: SessionRuntimeContext }>,
    activeSessionId: null as string | null,
    messages: [] as Array<{ id: string }>,
    agentTurns: [] as Array<{ id: string }>,
    sessionMessages: {} as Record<string, Array<{ id: string; sessionId: string; role: string; content: string; createdAt: number }>>,
  },
}));

vi.mock('./features/chat/ChatInterface', () => ({
  ChatInterface: ({ onTalkViewChange, sidebarExpand }: { onTalkViewChange?: (view: 'conversation' | 'graph') => void; sidebarExpand?: ReactNode }) => (
    <div data-testid="chat-interface">
      {sidebarExpand}
      Chat
      <textarea aria-label="Unsent draft" defaultValue="" />
      <button type="button" data-testid="mock-switch-graph" onClick={() => onTalkViewChange?.('graph')}>
        Graph
      </button>
    </div>
  ),
}));

vi.mock('./features/chat/CanvasPanel', () => ({
  CanvasPanel: () => <div data-testid="canvas-panel">Canvas</div>,
}));

vi.mock('./features/chat/graph/ExecutionGraphView', () => ({
  ExecutionGraphView: ({ onOpenSessionInConversation, sidebarExpand }: { onOpenSessionInConversation?: (sessionId: string) => void; sidebarExpand?: ReactNode }) => (
    <div data-testid="execution-graph-view">
      {sidebarExpand}
      Graph
      <button
        type="button"
        data-testid="mock-open-child-chat"
        onClick={() => onOpenSessionInConversation?.('cli-child-1')}
      >
        Open child chat
      </button>
    </div>
  ),
}));

vi.mock('./features/sessions/ConversationPanel', () => ({
  ConversationPanel: ({
    onSelect,
    viewSwitcher,
  }: {
    onSelect?: () => void;
    viewSwitcher?: React.ReactNode;
  }) => (
    <div data-testid="conversation-panel">
      Conversations
      <button
        type="button"
        data-testid="mock-select-conversation"
        onClick={() => onSelect?.()}
      >
        Select conversation
      </button>
      {viewSwitcher}
    </div>
  ),
}));

vi.mock('./features/sessions/ConversationManagerPanel', () => ({
  ConversationManagerPanel: ({
    onNavigate,
    onOpenSession,
  }: {
    onNavigate?: () => void;
    onOpenSession?: (sessionId: string) => void;
  }) => (
    <div data-testid="conversation-manager-panel">
      Active
      <button
        type="button"
        data-testid="mock-open-agent-session"
        onClick={() => onOpenSession?.('agent-child-1')}
      >
        Open agent session
      </button>
      <button
        type="button"
        data-testid="mock-navigate-conversations"
        onClick={() => onNavigate?.()}
      >
        Go conversations
      </button>
    </div>
  ),
}));

vi.mock('./features/persona/PersonaPanel', () => ({
  PersonaPanel: () => <div data-testid="persona-panel">Personas</div>,
}));

vi.mock('./features/settings/registry', () => ({
  SETTINGS_BLOCKS: [{ id: 'llm', label: 'LLM Settings', icon: null, component: () => <button type="button">Add provider</button> }],
}));

vi.mock('./features/workspaces/WorkspacePanel', () => ({
  WorkspacePanel: () => <div data-testid="workspace-panel">Files</div>,
}));

vi.mock('./features/mcp/MCPPanel', () => ({
  MCPPanel: () => <div data-testid="mcp-panel">MCP</div>,
}));

vi.mock('./features/tools/ToolPanel', () => ({
  ToolPanel: () => <div data-testid="tool-panel">Native tools</div>,
}));

vi.mock('./features/raapp/RAAppManager', () => ({
  RAAppManager: () => <div data-testid="raapp-manager">RAApps</div>,
}));

vi.mock('./features/skills/SkillListPanel', () => ({
  SkillListPanel: () => <div data-testid="skill-list-panel">Skill list</div>,
}));

vi.mock('./features/skills/SkillEditorPanel', () => ({
  SkillEditorPanel: () => <div data-testid="skill-editor-panel">Skill editor</div>,
}));

vi.mock('./features/memory/MemoryPage', () => ({
  MemoryPage: () => <div data-testid="memory-page">Memory</div>,
}));

vi.mock('./features/landing/LandingPage', () => ({
  LandingPage: ({ onNavigateToChat, onOpenSessionInChat }: { onNavigateToChat: () => void; onOpenSessionInChat?: (sessionId: string) => void }) => (
    <div data-testid="landing-page">
      Landing
      <button data-testid="landing-to-chat" onClick={onNavigateToChat}>Open chat</button>
      <button data-testid="landing-open-approval" onClick={() => onOpenSessionInChat?.('session-1')}>Open approval</button>
    </div>
  ),
}));

vi.mock('./components/ui/BackendStatusBadge', () => ({
  BackendStatusBadge: () => <div data-testid="backend-status-badge">Backend badge</div>,
}));

vi.mock('./features/observability/ObservabilityPage', () => ({
  ObservabilityPage: () => <div data-testid="observability-page">Observability</div>,
}));

vi.mock('./features/architect', () => ({
  ArchitectPage: () => <div data-testid="architect-page">Architect editor</div>,
}));

vi.mock('./store/sessionStore', () => ({
  useSessionStore: Object.assign((selector?: (state: {
    sessions: Array<{ id: string; updatedAt: number; title?: string }>;
    activeSessionId: string | null;
    messages: Array<{ id: string }>;
    agentTurns: Array<{ id: string }>;
    sessionMessages: Record<string, Array<{ id: string; sessionId: string; role: string; content: string; createdAt: number }>>;
    setActiveSession: typeof setActiveSession;
    setSessions: typeof setSessions;
  }) => unknown) => {
    const now = Date.now();
    const state = {
      sessions: [
        ...sessionStoreState.sessions,
        ...(sessionStoreState.activeSessionId === 'new-chat-session'
          ? [{ id: 'new-chat-session', title: 'New Chat', updatedAt: now }]
          : []),
      ],
      activeSessionId: sessionStoreState.activeSessionId,
      messages: sessionStoreState.messages,
      agentTurns: sessionStoreState.agentTurns,
      sessionMessages: sessionStoreState.sessionMessages,
      setActiveSession,
      setSessions,
    };
    return selector ? selector(state) : state;
  }, {
    getState: () => ({
      sessions: sessionStoreState.sessions,
      activeSessionId: sessionStoreState.activeSessionId,
      sessionMessages: sessionStoreState.sessionMessages,
    }),
  }),
}));

vi.mock('./services/apiClient', () => ({
  apiClient: {
    get: vi.fn((url: string) => {
      if (url === '/api/llm/config') {
        return Promise.resolve({ data: CONFIG_WITH_API_KEY });
      }
      return Promise.resolve({ data: [] });
    }),
  },
}));

vi.mock('./services/sessionBootstrap', () => ({
  loadConversationSessions,
  loadRuntimeWatchlist,
}));

vi.mock('./features/chat/runtimeWatchHistoryBootstrap', () => ({
  preloadRuntimeWatchSessionHistory,
}));

vi.mock('./services/sessionWatchRegistry', () => ({
  identifyWatchedSession,
  replaceBaselineWatchedSessions,
  resetSessionWatchConnectionEpoch,
}));

vi.mock('./services/eventBus', () => ({
  eventBus: {
    connected: true,
    onReconnect,
  },
}));

vi.mock('./store/agentStore', () => ({
  useAgentStore: (selector: (state: {
    pendingConfirmations: Record<string, unknown>;
    pendingBudgetApprovals: Record<string, unknown>;
    runtimeActivitySnapshots: Record<string, unknown>;
    setCanvasOpen: typeof setCanvasOpen;
  }) => unknown) => selector({
    pendingConfirmations: agentStoreState.pendingConfirmations,
    pendingBudgetApprovals: agentStoreState.pendingBudgetApprovals,
    runtimeActivitySnapshots: agentStoreState.runtimeActivitySnapshots,
    setCanvasOpen,
  }),
}));

vi.mock('./services/backendHealth', () => ({
  backendHealth: {
    start: vi.fn(),
  },
}));

vi.mock('./features/settings/settingsStore', () => ({
  useSettingsStore: (selector: (state: {
    setBackendConfig: typeof setBackendConfig;
    requestedSettingsTab: null;
    clearRequestedSettingsTab: () => void;
    requestRuntimeModelFocus: () => void;
  }) => unknown) => selector({ setBackendConfig, requestedSettingsTab: null,
    clearRequestedSettingsTab: () => undefined, requestRuntimeModelFocus: () => undefined }),
}));

function makeWaitingRuntimeSnapshot(sessionId: string): RuntimeActivitySnapshot {
  const now = Date.now();
  return {
    sessionId,
    active: false,
    turnId: 'turn-1',
    queueLength: 0,
    pendingConfirmations: [],
    pendingBudgetApprovals: [],
    toolActivities: [],
    childExecutions: [],
    updatedAt: now,
    run: {
      id: 'run-1',
      sessionId,
      turnId: 'turn-1',
      phase: 'tool_running',
      status: 'waiting_on_orchestrator',
      retryCount: 0,
      safeResume: true,
      startedAt: now - 1,
      updatedAt: now,
      lastHeartbeatAt: now,
    } as unknown as RuntimeActivitySnapshot['run'],
  };
}

function deferredSessions() {
  let resolve!: (sessions: typeof sessionStoreState.sessions) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<typeof sessionStoreState.sessions>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('App view state persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    agentStoreState.pendingConfirmations = {};
    agentStoreState.pendingBudgetApprovals = {};
    agentStoreState.runtimeActivitySnapshots = {};
    sessionStoreState.sessions = [
      { id: 'session-1', title: 'Session 1', updatedAt: Date.now() - 60_000 },
      { id: 'session-2', updatedAt: Date.now() - 48 * 60 * 60 * 1000 },
    ];
    sessionStoreState.activeSessionId = null;
    sessionStoreState.messages = [];
    sessionStoreState.agentTurns = [];
    sessionStoreState.sessionMessages = {};
    setActiveSession.mockReset();
    setSessions.mockReset();
    setSessions.mockImplementation((sessions) => { sessionStoreState.sessions = sessions; });
    identifyWatchedSession.mockReset();
    replaceBaselineWatchedSessions.mockReset();
    resetSessionWatchConnectionEpoch.mockReset();
    onReconnect.mockClear();
    reconnectHandlers.length = 0;
    loadConversationSessions.mockReset();
    loadRuntimeWatchlist.mockReset();
    preloadRuntimeWatchSessionHistory.mockReset();
    preloadRuntimeWatchSessionHistory.mockResolvedValue(undefined);
    loadConversationSessions.mockResolvedValue([
      { id: 'session-1', title: 'Session 1', updatedAt: Date.now() },
      { id: 'agent-child-1', title: 'Agent child', updatedAt: Date.now(), kind: 'subagent', parentSessionId: 'session-1' },
    ]);
    loadRuntimeWatchlist.mockResolvedValue([
      { sessionId: 'session-1', reasons: ['active'] },
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('refreshes observer metadata on Home to Talk without remounting the draft', async () => {
    const oldSession = { id: 'session-1', title: 'Old observer title', updatedAt: 1 };
    const freshSession = { id: 'session-1', title: 'Current observer title', updatedAt: 200 };
    sessionStoreState.sessions = [oldSession];
    setSessions.mockImplementation((sessions) => { sessionStoreState.sessions = sessions; });
    loadConversationSessions.mockResolvedValue([freshSession]);
    render(<App />);
    const draft = screen.getByLabelText('Unsent draft');
    const sidebar = screen.getByTestId('conversation-panel');
    fireEvent.change(draft, { target: { value: 'Keep this draft' } });
    await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
    expect(sessionStoreState.sessions).toEqual([oldSession]);

    fireEvent.click(screen.getByTestId('nav-talk'));

    await waitFor(() => expect(sessionStoreState.sessions).toEqual([freshSession]));
    expect(loadConversationSessions).toHaveBeenCalledWith({ force: true });
    expect(screen.getByLabelText('Unsent draft')).toBe(draft);
    expect(screen.getByTestId('conversation-panel')).toBe(sidebar);
    expect(draft).toHaveValue('Keep this draft');
  });

  it.each([false, true])('preserves initial bootstrap semantics with populated store: %s', async (populated) => {
    const initial = { id: 'session-1', title: 'Existing session', updatedAt: 1 };
    const fetched = { id: 'session-2', title: 'Fetched session', updatedAt: 2 };
    sessionStoreState.sessions = populated ? [initial] : [];
    sessionStorage.setItem('kalio:app-view-state', JSON.stringify({ activeSection: 'talk' }));
    loadConversationSessions.mockResolvedValue([fetched]);
    render(<App />);
    await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
    expect(sessionStoreState.sessions).toEqual(populated ? [initial] : [fetched]);
    expect(loadConversationSessions).toHaveBeenCalledTimes(populated ? 0 : 1);
    if (!populated) expect(loadConversationSessions).toHaveBeenCalledWith();
    expect(loadRuntimeWatchlist).toHaveBeenCalledTimes(1);
    expect(preloadRuntimeWatchSessionHistory).toHaveBeenCalledWith(expect.objectContaining({
      sessions: populated ? [initial] : [fetched],
    }));
  });

  it('deduplicates initial metadata requests during App StrictMode effect replay', async () => {
    const bootstrap = await vi.importActual<typeof import('./services/sessionBootstrap')>('./services/sessionBootstrap');
    const request = deferredSessions();
    sessionStoreState.sessions = [];
    loadConversationSessions.mockImplementation(bootstrap.loadConversationSessions);
    vi.mocked(apiClient.get).mockImplementationOnce(() => request.promise.then((data) => ({ data })));
    render(<StrictMode><App /></StrictMode>);
    const fresh = { id: 'session-1', title: 'Single initial request', updatedAt: 100 };
    await act(async () => request.resolve([fresh]));
    expect(sessionStoreState.sessions).toEqual([fresh]);
    expect(vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === '/api/sessions')).toHaveLength(1);
    expect(loadConversationSessions.mock.calls).toEqual([[], []]);
    expect(replaceBaselineWatchedSessions).toHaveBeenCalledTimes(1);
  });

  it('starts one fresh request per rapid Talk edge and ignores the older response', async () => {
    sessionStoreState.sessions = [{ id: 'session-1', title: 'Initial', updatedAt: 1 }];
    const older = deferredSessions();
    const latest = deferredSessions();
    loadConversationSessions.mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise);
    render(<App />);
    await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
    const draft = screen.getByLabelText('Unsent draft');
    fireEvent.change(draft, { target: { value: 'Streaming chat draft' } });
    fireEvent.click(screen.getByTestId('nav-talk'));
    fireEvent.click(screen.getByTestId('nav-talk'));
    fireEvent.click(screen.getByTestId('nav-home'));
    fireEvent.click(screen.getByTestId('landing-to-chat'));
    expect(loadConversationSessions.mock.calls).toEqual([[{ force: true }], [{ force: true }]]);
    const fresh = { id: 'session-1', title: 'Fresh Talk', updatedAt: 300 };
    await act(async () => latest.resolve([fresh]));
    expect(sessionStoreState.sessions).toEqual([fresh]);
    // Even a higher timestamp cannot let an obsolete request replace this result.
    await act(async () => older.resolve([{ id: 'session-1', title: 'Obsolete request', updatedAt: 400 }]));
    expect(sessionStoreState.sessions).toEqual([fresh]);
    expect(loadRuntimeWatchlist).toHaveBeenCalledTimes(2);
    expect(loadRuntimeWatchlist).toHaveBeenLastCalledWith({ force: true });
    expect(screen.getByLabelText('Unsent draft')).toBe(draft);
    expect(draft).toHaveValue('Streaming chat draft');
  });

  it('restores reconnect watches with current metadata and active id after Talk supersedes its load', async () => {
    const reconnect = deferredSessions();
    const talk = deferredSessions();
    loadConversationSessions.mockReturnValueOnce(reconnect.promise).mockReturnValueOnce(talk.promise);
    render(<App />);
    await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
    act(() => reconnectHandlers[0]?.());
    fireEvent.click(screen.getByTestId('nav-talk'));
    const fresh = { id: 'session-1', title: 'Talk metadata', updatedAt: Date.now() + 1000 };
    await act(async () => talk.resolve([fresh]));
    sessionStoreState.activeSessionId = 'current-active-session';
    await act(async () => reconnect.resolve([{ id: 'session-1', title: 'Old reconnect', updatedAt: 1 }]));
    expect(sessionStoreState.sessions).toEqual([fresh]);
    expect(replaceBaselineWatchedSessions).toHaveBeenLastCalledWith(['session-1'], 'reconnect-watchlist');
    expect(preloadRuntimeWatchSessionHistory).toHaveBeenLastCalledWith({
      sessions: [fresh], runtimeWatchTargets: [{ sessionId: 'session-1', reasons: ['active'] }], force: true,
    });
    expect(identifyWatchedSession).toHaveBeenLastCalledWith('current-active-session', 'reconnect-active-session', { sticky: true });
    expect(resetSessionWatchConnectionEpoch).toHaveBeenCalledTimes(1);
  });

  it('ignores a late Talk response after a newer reconnect refresh', async () => {
    sessionStoreState.sessions = [{ id: 'session-1', title: 'Initial', updatedAt: 1 }];
    const talk = deferredSessions();
    const reconnect = deferredSessions();
    loadConversationSessions.mockReturnValueOnce(talk.promise).mockReturnValueOnce(reconnect.promise);
    render(<App />);
    await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId('nav-talk'));
    act(() => reconnectHandlers[0]?.());
    const fresh = { id: 'session-1', title: 'Reconnected', updatedAt: 300 };
    await act(async () => reconnect.resolve([fresh]));
    await act(async () => talk.resolve([{ id: 'session-1', title: 'Obsolete Talk', updatedAt: 400 }]));
    expect(sessionStoreState.sessions).toEqual([fresh]);
  });

  it('restores initial watches without overwriting Talk metadata when bootstrap arrives late', async () => {
    sessionStoreState.sessions = [];
    const bootstrap = deferredSessions();
    const talk = deferredSessions();
    loadConversationSessions.mockReturnValueOnce(bootstrap.promise).mockReturnValueOnce(talk.promise);
    render(<App />);
    fireEvent.click(screen.getByTestId('nav-talk'));
    const fresh = { id: 'session-1', title: 'Talk is current', updatedAt: 300 };
    await act(async () => talk.resolve([fresh]));
    await act(async () => bootstrap.resolve([{ id: 'session-1', title: 'Obsolete bootstrap', updatedAt: 400 }]));
    expect(sessionStoreState.sessions).toEqual([fresh]);
    expect(replaceBaselineWatchedSessions).toHaveBeenCalledWith(['session-1'], 'bootstrap-watchlist');
    expect(preloadRuntimeWatchSessionHistory).toHaveBeenCalledWith(expect.objectContaining({ sessions: [fresh] }));
  });

  it('does not let a late initial watchlist replace reconnect watches', async () => {
    let resolveWatchlist!: (targets: Array<{ sessionId: string; reasons: string[] }>) => void;
    loadRuntimeWatchlist.mockReturnValueOnce(new Promise((resolve) => { resolveWatchlist = resolve; }));
    render(<App />);
    act(() => reconnectHandlers[0]?.());
    await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalledWith(['session-1'], 'reconnect-watchlist'));
    await act(async () => resolveWatchlist([{ sessionId: 'obsolete-root', reasons: ['active'] }]));
    expect(replaceBaselineWatchedSessions).toHaveBeenCalledTimes(1);
    expect(preloadRuntimeWatchSessionHistory).toHaveBeenCalledTimes(1);
  });

  it('merges Talk metadata against current local sessions at apply time', async () => {
    const request = deferredSessions();
    loadConversationSessions.mockReturnValueOnce(request.promise);
    render(<App />);
    await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId('nav-talk'));
    const local = { id: 'session-1', title: 'Newer socket metadata', updatedAt: 500 };
    const pending = {
      id: 'pending-host-session:observer', title: 'Pending local host', updatedAt: 600,
      runtimeContext: { runtimeKind: 'chat' as const, pendingHostSession: true },
    };
    sessionStoreState.sessions = [pending, local];
    await act(async () => request.resolve([{ id: 'session-1', title: 'Older server snapshot', updatedAt: 400 }]));
    expect(sessionStoreState.sessions).toEqual([pending, local]);
  });

  it.each(['bootstrap', 'reconnect', 'Talk'])('retains metadata after %s failure and retries on later Talk entry', async (source) => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failure = deferredSessions();
    if (source === 'bootstrap') sessionStoreState.sessions = [];
    loadConversationSessions.mockReturnValueOnce(failure.promise);
    render(<App />);
    if (source !== 'bootstrap') {
      await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
      if (source === 'reconnect') act(() => reconnectHandlers[0]?.());
      else fireEvent.click(screen.getByTestId('nav-talk'));
    }
    const before = [...sessionStoreState.sessions];
    await act(async () => failure.reject(new Error('Offline metadata')));
    expect(sessionStoreState.sessions).toEqual(before);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(source === 'Talk' ? 'Talk entry' : source), expect.any(Error));
    fireEvent.click(screen.getByTestId('nav-home'));
    const fresh = { id: 'session-1', title: 'Recovered', updatedAt: Date.now() + 1000 };
    loadConversationSessions.mockResolvedValueOnce([fresh]);
    fireEvent.click(screen.getByTestId('nav-talk'));
    await waitFor(() => expect(sessionStoreState.sessions).toEqual([fresh]));
  });

  it.each(['bootstrap', 'reconnect', 'Talk'])('ignores pending %s results after App unmount', async (source) => {
    const request = deferredSessions();
    if (source === 'bootstrap') sessionStoreState.sessions = [];
    loadConversationSessions.mockReturnValueOnce(request.promise);
    const view = render(<App />);
    if (source !== 'bootstrap') {
      await waitFor(() => expect(replaceBaselineWatchedSessions).toHaveBeenCalled());
      if (source === 'reconnect') act(() => reconnectHandlers[0]?.());
      else fireEvent.click(screen.getByTestId('nav-talk'));
    }
    const before = [...sessionStoreState.sessions];
    setSessions.mockClear();
    replaceBaselineWatchedSessions.mockClear();
    preloadRuntimeWatchSessionHistory.mockClear();
    identifyWatchedSession.mockClear();
    view.unmount();
    await act(async () => request.resolve([{ id: 'session-1', title: 'After unmount', updatedAt: Date.now() + 1000 }]));
    expect(sessionStoreState.sessions).toEqual(before);
    expect(setSessions).not.toHaveBeenCalled();
    expect(replaceBaselineWatchedSessions).not.toHaveBeenCalled();
    expect(preloadRuntimeWatchSessionHistory).not.toHaveBeenCalled();
    expect(identifyWatchedSession).not.toHaveBeenCalled();
  });

  it.each(['Escape', 'button'])('returns Settings focus to the mounted nav after %s removes the inert app shell', async (method) => {
    const user = userEvent.setup();
    const nativeFocus = HTMLElement.prototype.focus;
    // jsdom does not enforce inertness. Model the browser rule at the DOM boundary,
    // keeping App, AppNavRail and SettingsModal real so commit ordering is exercised.
    const blockedFocus = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      if (this.closest('[inert]')) { blockedFocus(); return; }
      nativeFocus.call(this, options);
    });
    render(<App />);
    const opener = screen.getByRole('button', { name: 'Settings' });
    await user.click(opener);
    expect(opener.isConnected).toBe(true);
    expect(opener.closest('[inert]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Close settings' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Add provider' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close settings' })).toHaveFocus();
    if (method === 'Escape') await user.keyboard('{Escape}');
    else await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
    expect(opener.closest('[inert]')).toBeNull();
    expect(blockedFocus).toHaveBeenCalled();
    expect(opener).toHaveFocus();
  });

  it.each([null, 'session-1'])('preserves the Talk surface across 1024 to 1023 with session %s', (sessionId) => {
    vi.stubGlobal('innerWidth', 1440);
    sessionStoreState.activeSessionId = sessionId;
    render(<App />);
    fireEvent.click(screen.getByTestId('nav-talk'));
    const draft = screen.getByRole('textbox', { name: 'Unsent draft' });
    fireEvent.change(draft, { target: { value: 'Keep my unsent draft' } });

    vi.stubGlobal('innerWidth', 1024);
    fireEvent(window, new Event('resize'));
    expect(screen.getByTestId('conversation-panel')).toBeInTheDocument();
    expect(draft.closest('[class~="hidden"][class~="lg:flex"]')).not.toBeNull();
    vi.stubGlobal('innerWidth', 1023);
    fireEvent(window, new Event('resize'));

    expect(screen.getByTestId('talk-sidebar-expand')).toBeInTheDocument();
    expect(screen.queryByTestId('conversation-panel')).not.toBeInTheDocument();
    expect(draft.closest('[class~="hidden"][class~="lg:flex"]')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Unsent draft' })).toBe(draft);
    expect(draft).toHaveValue('Keep my unsent draft');

    fireEvent.click(screen.getByRole('button', { name: 'Show conversations' }));
    expect(draft.closest('[class~="hidden"][class~="lg:flex"]')).not.toBeNull();
    vi.stubGlobal('innerWidth', 800);
    fireEvent(window, new Event('resize'));
    expect(screen.getByTestId('conversation-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide conversations' }));
    expect(screen.getByTestId('talk-sidebar-expand')).toBeInTheDocument();

    vi.stubGlobal('innerWidth', 1440);
    fireEvent(window, new Event('resize'));
    expect(screen.getByRole('textbox', { name: 'Unsent draft' })).toBe(draft);
    expect(draft).toHaveValue('Keep my unsent draft');
    expect(setActiveSession).not.toHaveBeenCalled();
  });

  it('keeps the initial compact list until a conversation is selected', () => {
    vi.stubGlobal('innerWidth', 390);
    render(<App />);
    fireEvent.click(screen.getByTestId('nav-talk'));
    vi.stubGlobal('innerWidth', 800);
    fireEvent(window, new Event('resize'));
    expect(screen.getByTestId('conversation-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('talk-sidebar-expand')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mock-select-conversation'));
    expect(screen.getByTestId('talk-sidebar-expand')).toBeInTheDocument();
  });

  it('does not switch to a conversation when crossing the breakpoint outside Talk', () => {
    vi.stubGlobal('innerWidth', 1440);
    render(<App />);
    vi.stubGlobal('innerWidth', 1023);
    fireEvent(window, new Event('resize'));
    fireEvent.click(screen.getByTestId('nav-talk'));
    expect(screen.getByTestId('conversation-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('talk-sidebar-expand')).not.toBeInTheDocument();
  });

  it('opens a Home approval directly in the conversation on compact screens even after using graph', async () => {
    vi.stubGlobal('innerWidth', 390);
    localStorage.setItem('kalio:talk-view', 'graph');
    render(<App />);

    await act(async () => { fireEvent.click(screen.getByTestId('landing-open-approval')); });

    expect(setActiveSession).toHaveBeenCalledWith('session-1');
    expect(screen.getByTestId('talk-sidebar-expand')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-graph-view')).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-panel')).not.toBeInTheDocument();
  });

  it('hydrates the stored section and nested tab on first mount', () => {
    sessionStorage.setItem('kalio:app-view-state', JSON.stringify({
      activeSection: 'mind',
      talkTab: 'agents',
      toolsTab: 'mcp',
      mindTab: 'personas',
      selectedSkillId: 'skill-42',
    }));

    render(<App />);

    expect(screen.getByTestId('persona-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('landing-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('memory-page')).not.toBeInTheDocument();
  });

  it('restores the active section and nested tab after remount', async () => {
    const firstRender = render(<App />);

    fireEvent.click(screen.getByTestId('nav-tools'));
    fireEvent.click(screen.getByTestId('tools-tab-raapps'));

    expect(screen.getByTestId('raapp-manager')).toBeInTheDocument();

    firstRender.unmount();

    render(<App />);

    expect(screen.getByTestId('raapp-manager')).toBeInTheDocument();
    expect(screen.queryByTestId('landing-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-panel')).not.toBeInTheDocument();
  });

  it('hydrates the stored talk graph view on first mount', () => {
    localStorage.setItem('kalio:talk-view', 'graph');

    render(<App />);

    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();
    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
    expect(screen.queryByTestId('canvas-panel')).not.toBeInTheDocument();
  });

  it('persists the selected talk graph view after remount', () => {
    const firstRender = render(<App />);

    fireEvent.click(screen.getByTestId('landing-to-chat'));
    fireEvent.click(screen.getByTestId('mock-switch-graph'));

    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();

    firstRender.unmount();

    render(<App />);

    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();
    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
  });

  it('switches views from the conversation surface without creating a session first', () => {
    render(<App />);

    fireEvent.click(screen.getByTestId('landing-to-chat'));
    fireEvent.click(screen.getByTestId('mock-switch-graph'));

    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();
    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
  });

  it('collapses and restores the Talk sidebar so the graph can use the full workspace', () => {
    localStorage.setItem('kalio:talk-view', 'graph');

    render(<App />);

    fireEvent.click(screen.getByTestId('talk-sidebar-collapse'));

    expect(screen.getByTestId('execution-graph-view')).toContainElement(screen.getByTestId('talk-sidebar-expand'));
    expect(screen.queryByTestId('conversation-panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('talk-sidebar-expand'));

    expect(screen.getByTestId('conversation-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('talk-sidebar-expand')).not.toBeInTheDocument();
  });

  it('puts the sidebar restore control inside the conversation pane', () => {
    render(<App />);

    fireEvent.click(screen.getByTestId('talk-sidebar-collapse'));
    expect(screen.getByTestId('chat-interface')).toContainElement(screen.getByTestId('talk-sidebar-expand'));
    expect(screen.queryByTestId('conversation-panel')).not.toBeInTheDocument();
  });

  it('shows the conversation view when landing starts a chat from a stored graph view', () => {
    sessionStorage.setItem('kalio:app-view-state', JSON.stringify({
      activeSection: 'landing',
      talkTab: 'conversations',
      talkView: 'graph',
      toolsTab: 'native',
      mindTab: 'memory',
      selectedSkillId: null,
    }));

    render(<App />);

    fireEvent.click(screen.getByTestId('landing-to-chat'));

    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-graph-view')).not.toBeInTheDocument();
  });

  it('keeps the graph view active for an empty New Chat session', () => {
    localStorage.setItem('kalio:talk-view', 'graph');
    sessionStoreState.activeSessionId = 'new-chat-session';
    sessionStoreState.messages = [];
    sessionStoreState.agentTurns = [];

    render(<App />);

    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();
    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
  });

  it('opens graph child sessions in the conversation view', () => {
    localStorage.setItem('kalio:talk-view', 'graph');

    render(<App />);

    fireEvent.click(screen.getByTestId('mock-open-child-chat'));

    expect(setActiveSession).toHaveBeenCalledWith('cli-child-1');
    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-graph-view')).not.toBeInTheDocument();
  });

  it('keeps the graph view active when the sidebar selects a conversation', () => {
    localStorage.setItem('kalio:talk-view', 'graph');

    render(<App />);

    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mock-select-conversation'));

    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();
    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
  });

  it('keeps the selected view when opening agent-run sessions from the agent sidebar', () => {
    sessionStorage.setItem('kalio:app-view-state', JSON.stringify({
      activeSection: 'talk',
      talkTab: 'agents',
      toolsTab: 'native',
      mindTab: 'memory',
      selectedSkillId: null,
    }));
    localStorage.setItem('kalio:talk-view', 'graph');

    render(<App />);

    expect(screen.getByTestId('conversation-manager-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mock-open-agent-session'));

    expect(setActiveSession).toHaveBeenCalledWith('agent-child-1');
    expect(screen.getByTestId('execution-graph-view')).toBeInTheDocument();
    expect(screen.getByTestId('chat-interface')).toBeInTheDocument();
  });

  it('shows recent completed talk activity badge instead of total conversation count', () => {
    localStorage.setItem('kalio:last-talk-active-at', String(Date.now() - 10 * 60_000));

    render(<App />);

    const badge = screen.getByTestId('nav-talk-activity-count');
    expect(badge).toHaveTextContent('1');
    expect(badge).toHaveAttribute('title', '1 completed or updated chat since last Talk activity');
    expect(badge).not.toHaveTextContent('2');
  });

  it('prioritizes pending approval badge over completed talk activity', () => {
    localStorage.setItem('kalio:last-talk-active-at', String(Date.now() - 10 * 60_000));
    agentStoreState.pendingConfirmations = {
      'session-1': [
        {
          requestId: 'request-a',
          toolCallId: 'call-a',
          sessionId: 'session-1',
          toolName: 'fs_write',
          args: {},
          timeoutMs: 30_000,
        },
        {
          requestId: 'request-b',
          toolCallId: 'call-b',
          sessionId: 'session-1',
          toolName: 'fs_write',
          args: {},
          timeoutMs: 30_000,
        },
      ],
    };
    agentStoreState.pendingBudgetApprovals = {};

    render(<App />);

    const badge = screen.getByTestId('nav-talk-activity-count');
    expect(badge).toHaveTextContent('2');
    expect(badge).toHaveAttribute('title', '2 approvals waiting');
    expect(badge).toHaveClass('badge-warning');
    expect(badge).toHaveClass('animate-pulse');
  });

  it('uses runtime attention count for the Talk badge when a child session is waiting on the orchestrator', () => {
    agentStoreState.runtimeActivitySnapshots = {
      'session-1': makeWaitingRuntimeSnapshot('session-1'),
    };

    render(<App />);

    const badge = screen.getByTestId('nav-talk-activity-count');
    expect(badge).toHaveTextContent('1');
    expect(badge).toHaveAttribute('title', '1 runtime item needs attention');
    expect(badge).toHaveClass('badge-warning');
  });

  it('removes the Runs indicator when a passive runtime notice expires', () => {
    const now = 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const occurredAt = now - ((5 * 60 * 1000) - 500);
    sessionStoreState.sessions = [{
      id: 'session-1',
      title: 'Expiring run',
      updatedAt: occurredAt,
      kind: 'subagent',
    }];
    sessionStoreState.sessionMessages = {
      'session-1': [{
        id: 'runtime-error-session-1',
        sessionId: 'session-1',
        role: 'tool_result',
        content: JSON.stringify({
          toolResultErrorCode: 'TOOL_RUNTIME_ERROR',
          toolResultErrorMessage: 'Runtime error',
        }),
        createdAt: occurredAt,
      }],
    };

    render(<App />);

    expect(screen.getByTestId('active-tab-pending-dot')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.queryByTestId('active-tab-pending-dot')).not.toBeInTheDocument();
  });

  it('removes the Runs indicator when the runtime notice is reviewed', () => {
    const now = 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    sessionStoreState.sessions = [{
      id: 'session-1',
      title: 'Reviewed run',
      updatedAt: now - 1_000,
      kind: 'subagent',
    }];
    sessionStoreState.sessionMessages = {
      'session-1': [{
        id: 'runtime-error-session-1',
        sessionId: 'session-1',
        role: 'tool_result',
        content: JSON.stringify({
          toolResultErrorCode: 'TOOL_RUNTIME_ERROR',
          toolResultErrorMessage: 'Runtime error',
        }),
        createdAt: now - 1_000,
      }],
    };

    render(<App />);

    expect(screen.getByTestId('active-tab-pending-dot')).toBeInTheDocument();
    act(() => {
      writeReviewedRuntimeAttentionKeys(new Set([`runtime_error:session-1:${now - 1_000}`]));
    });

    expect(screen.queryByTestId('active-tab-pending-dot')).not.toBeInTheDocument();
  });

  it('identifies only watched roots during bootstrap so Home can replay live HITL state', async () => {
    sessionStoreState.sessions = [];
    const sessionsFromApi = [
      { id: 'session-1', title: 'Session 1', updatedAt: 1 },
      { id: 'agent-child-1', title: 'Agent child', updatedAt: 2, kind: 'subagent', parentSessionId: 'session-1' },
    ];
    loadConversationSessions.mockResolvedValue(sessionsFromApi);
    loadRuntimeWatchlist.mockResolvedValue([
      { sessionId: 'session-1', reasons: ['pending_confirmation'] },
    ]);

    render(<App />);

    await waitFor(() => {
      expect(loadConversationSessions).toHaveBeenCalledWith();
    });
    expect(setSessions).toHaveBeenCalledWith([
      sessionsFromApi[0],
      sessionsFromApi[1],
    ]);
    expect(replaceBaselineWatchedSessions).toHaveBeenCalledWith(['session-1'], 'bootstrap-watchlist');
    expect(preloadRuntimeWatchSessionHistory).toHaveBeenCalledWith(expect.objectContaining({
      sessions: expect.arrayContaining([
        sessionsFromApi[0],
        sessionsFromApi[1],
      ]),
      runtimeWatchTargets: [{ sessionId: 'session-1', reasons: ['pending_confirmation'] }],
    }));
    expect(identifyWatchedSession).not.toHaveBeenCalledWith('agent-child-1', expect.any(String), expect.anything());
  });

  it('re-identifies only watched sessions after socket reconnect for Home HITL replay', () => {
    render(<App />);

    identifyWatchedSession.mockClear();
    reconnectHandlers[0]?.();

    return waitFor(() => {
      expect(resetSessionWatchConnectionEpoch).toHaveBeenCalledWith('socket-reconnect');
      expect(loadRuntimeWatchlist).toHaveBeenCalledWith({ force: true });
      expect(replaceBaselineWatchedSessions).toHaveBeenCalledWith(['session-1'], 'reconnect-watchlist');
      expect(preloadRuntimeWatchSessionHistory).toHaveBeenCalledWith(expect.objectContaining({
        sessions: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-child-1', kind: 'subagent', parentSessionId: 'session-1' }),
          expect.objectContaining({ id: 'session-1', title: 'Session 1' }),
        ]),
        runtimeWatchTargets: [{ sessionId: 'session-1', reasons: ['active'] }],
        force: true,
      }));
    });
  });

  it('re-identifies the active session on reconnect so HITL replay restores pending approvals', () => {
    sessionStoreState.activeSessionId = 'session-1';

    render(<App />);

    identifyWatchedSession.mockClear();
    reconnectHandlers[0]?.();

    return waitFor(() => {
      expect(identifyWatchedSession).toHaveBeenCalledWith('session-1', 'reconnect-active-session', { sticky: true });
    });
  });

  it('preserves pending host sessions when the bootstrap response arrives late', async () => {
    let resolveSessions!: (value: Array<{ id: string; updatedAt: number; title?: string; kind?: string; parentSessionId?: string; runtimeContext?: SessionRuntimeContext }>) => void;
    loadConversationSessions.mockImplementation(() => new Promise((resolve) => {
      resolveSessions = resolve;
    }));
    sessionStoreState.sessions = [];

    render(<App />);

    sessionStoreState.sessions = [
      {
        id: 'pending-host-session:temp-1',
        title: 'Local New',
        updatedAt: 10,
        runtimeContext: { runtimeKind: 'chat', pendingHostSession: true },
      },
    ];

    const delayedSessions = [
      { id: 'session-1', title: 'Session 1', updatedAt: 1 },
    ];

    await act(async () => {
      resolveSessions(delayedSessions);
    });

    await waitFor(() => {
      expect(setSessions).toHaveBeenCalledWith([
        {
          id: 'pending-host-session:temp-1',
          title: 'Local New',
          updatedAt: 10,
          runtimeContext: { runtimeKind: 'chat', pendingHostSession: true },
        },
        ...delayedSessions,
      ]);
    });
  });

  it('clears recent talk badge when user opens Talk', () => {
    localStorage.setItem('kalio:last-talk-active-at', String(Date.now() - 10 * 60_000));

    render(<App />);
    expect(screen.getByTestId('nav-talk-activity-count')).toHaveTextContent('1');

    fireEvent.click(screen.getByTestId('nav-talk'));

    expect(screen.queryByTestId('nav-talk-activity-count')).not.toBeInTheDocument();
  });

  it('opens the Architect section from the app rail', async () => {
    render(<App />);

    fireEvent.click(screen.getByTestId('nav-architect'));

    expect(await screen.findByTestId('architect-page')).toBeInTheDocument();
    expect(screen.queryByTestId('landing-page')).not.toBeInTheDocument();
  });

  it('opens the Observability section from the app rail', async () => {
    render(<App />);

    fireEvent.click(screen.getByTestId('nav-observe'));

    expect(await screen.findByTestId('observability-page')).toBeInTheDocument();
    expect(screen.queryByTestId('landing-page')).not.toBeInTheDocument();
  });

  it('REGRESSION: runtime config type accepts backend responses that include apiKey', () => {
    expect(CONFIG_WITH_API_KEY.apiKey).toBe('');
  });
});
