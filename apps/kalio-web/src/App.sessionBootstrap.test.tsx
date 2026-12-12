import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeWatchTarget, ToolConfirmationRequest } from '@kalio/types';
import { useAppSessionBootstrap } from './App.sessionBootstrap';
import { HomeHitlInbox } from './features/landing/HomeHitlInbox';
import { useAgentStore } from './store/agentStore';
import { useSessionStore } from './store/sessionStore';
import { clearSessionWatchRegistry, resetSessionWatchConnectionEpoch } from './services/sessionWatchRegistry';

const mocks = vi.hoisted(() => ({
  connected: true,
  loadConversationSessions: vi.fn().mockResolvedValue([]),
  loadRuntimeWatchlist: vi.fn<() => Promise<RuntimeWatchTarget[]>>(),
  preloadHistory: vi.fn().mockResolvedValue(undefined),
  identifySession: vi.fn<(sessionId: string) => void>(),
  onReconnect: vi.fn<(handler: () => void) => () => void>(() => () => undefined),
  confirmTool: vi.fn(),
}));

vi.mock('./services/sessionBootstrap', () => ({
  loadConversationSessions: mocks.loadConversationSessions,
  loadRuntimeWatchlist: mocks.loadRuntimeWatchlist,
}));
vi.mock('./features/chat/runtimeWatchHistoryBootstrap', () => ({ preloadRuntimeWatchSessionHistory: mocks.preloadHistory }));
vi.mock('./services/eventBus', () => ({ eventBus: {
  get connected() { return mocks.connected; },
  identifySession: mocks.identifySession,
  onReconnect: mocks.onReconnect,
  confirmTool: mocks.confirmTool,
} }));

const targets: RuntimeWatchTarget[] = [{ sessionId: 'rest-root', reasons: ['active'] }];

async function settle() {
  await act(async () => { await Promise.resolve(); });
}

describe('runtime watchlist discovery without reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.connected = true;
    mocks.identifySession.mockReset();
    mocks.loadRuntimeWatchlist.mockReset().mockResolvedValue([]);
    clearSessionWatchRegistry();
    useSessionStore.setState({ sessions: [], activeSessionId: null });
    useAgentStore.setState({ pendingConfirmations: {}, pendingBudgetApprovals: {}, sessionToolActivities: {} });
  });
  afterEach(() => {
    cleanup();
    clearSessionWatchRegistry();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('discovers a new parentless REST root while Home stays open and replays its child approval once', async () => {
    const approval: ToolConfirmationRequest = {
      requestId: 'approval', sessionId: 'rest-child', toolCallId: 'edit', toolName: 'fs_edit',
      args: { path: 'file.ts' }, timeoutMs: 0,
    };
    // Model the existing gateway descendant replay when the real registry identifies a new root.
    mocks.identifySession.mockImplementation((sessionId) => {
      if (sessionId === 'rest-root') useAgentStore.setState({ pendingConfirmations: { 'rest-child': [approval] } });
    });
    function Home() {
      useAppSessionBootstrap({ isTalkActive: false, isHomeActive: true });
      return <HomeHitlInbox onOpenSession={() => undefined} />;
    }
    render(<Home />);
    await settle();
    expect(screen.queryByText(/Waiting for approval/)).not.toBeInTheDocument();
    mocks.loadRuntimeWatchlist.mockResolvedValue(targets);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(mocks.identifySession).toHaveBeenCalledWith('rest-root');
    expect(screen.getAllByText(/Waiting for approval/)).toHaveLength(1);
    expect(mocks.preloadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ runtimeWatchTargets: targets }));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(mocks.identifySession.mock.calls.filter(([id]) => id === 'rest-root')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /approve/i }));
    expect(mocks.identifySession).toHaveBeenLastCalledWith('rest-child');
    expect(mocks.confirmTool).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'approval', sessionId: 'rest-child' }));
  });

  it('refreshes on Home entry and window focus without reloading conversation metadata', async () => {
    const view = renderHook((props) => useAppSessionBootstrap(props), {
      initialProps: { isTalkActive: false, isHomeActive: false },
    });
    await settle();
    const metadataCalls = mocks.loadConversationSessions.mock.calls.length;
    mocks.loadRuntimeWatchlist.mockResolvedValue(targets);
    view.rerender({ isTalkActive: false, isHomeActive: true });
    await settle();
    expect(mocks.identifySession).toHaveBeenCalledWith('rest-root');
    mocks.loadRuntimeWatchlist.mockResolvedValue([{ sessionId: 'focus-root', reasons: ['active'] }]);
    fireEvent.focus(window);
    await settle();
    expect(mocks.identifySession).toHaveBeenCalledWith('focus-root');
    expect(mocks.loadConversationSessions).toHaveBeenCalledTimes(metadataCalls);
  });

  it('retains existing watchers on refresh failure and retries on the next interval', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.loadRuntimeWatchlist.mockResolvedValue(targets);
    renderHook(() => useAppSessionBootstrap({ isTalkActive: false, isHomeActive: true }));
    await settle();
    mocks.loadRuntimeWatchlist.mockRejectedValueOnce(new Error('offline'));
    fireEvent.focus(window);
    await settle();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('watchlist'), expect.any(Error));
    // A later connection epoch must still have the baseline retained before the failed fetch.
    act(() => resetSessionWatchConnectionEpoch('failure-retention-check'));
    expect(mocks.identifySession.mock.calls.filter(([id]) => id === 'rest-root')).toHaveLength(2);
    mocks.loadRuntimeWatchlist.mockResolvedValue(targets);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(mocks.identifySession.mock.calls.filter(([id]) => id === 'rest-root')).toHaveLength(2);
    expect(mocks.loadRuntimeWatchlist).toHaveBeenCalledTimes(3);
  });

  it('ignores a stale discovery response after reconnect has restored newer watches', async () => {
    renderHook(() => useAppSessionBootstrap({ isTalkActive: false, isHomeActive: true }));
    await settle();
    let resolve!: (value: RuntimeWatchTarget[]) => void;
    mocks.loadRuntimeWatchlist.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    fireEvent.focus(window);
    mocks.loadRuntimeWatchlist.mockResolvedValue(targets);
    act(() => mocks.onReconnect.mock.calls[0]?.[0]());
    await settle();
    expect(mocks.identifySession).toHaveBeenCalledWith('rest-root');
    await act(async () => resolve([{ sessionId: 'stale-root', reasons: ['active'] }]));
    expect(mocks.identifySession).not.toHaveBeenCalledWith('stale-root');
    expect(mocks.preloadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ runtimeWatchTargets: targets, force: true }));
  });

  it('skips disconnected discovery, bounds in-flight requests and cleans up on unmount', async () => {
    const view = renderHook(() => useAppSessionBootstrap({ isTalkActive: false, isHomeActive: true }));
    await settle();
    mocks.connected = false;
    fireEvent.focus(window);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.loadRuntimeWatchlist).toHaveBeenCalledTimes(1);
    mocks.connected = true;
    let resolve!: (value: RuntimeWatchTarget[]) => void;
    mocks.loadRuntimeWatchlist.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    fireEvent.focus(window);
    fireEvent.focus(window);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.loadRuntimeWatchlist).toHaveBeenCalledTimes(2);
    view.unmount();
    await act(async () => resolve(targets));
    fireEvent.focus(window);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.loadRuntimeWatchlist).toHaveBeenCalledTimes(2);
    expect(mocks.identifySession).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
