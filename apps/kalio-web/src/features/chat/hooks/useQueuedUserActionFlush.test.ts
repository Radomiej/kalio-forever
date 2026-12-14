import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '@kalio/types';
import { useSessionStore } from '../../../store/sessionStore';
import { useQueuedUserActionFlush } from './useQueuedUserActionFlush';

const bus = vi.hoisted(() => ({ connected: true, sendMessage: vi.fn(() => true) }));
vi.mock('../../../services/eventBus', () => ({ eventBus: bus }));

const session: ChatSession = { id: 's1', personaId: 'ra-apps', title: 'App', createdAt: 1, updatedAt: 1 };

describe('useQueuedUserActionFlush (moved from ChatInterface, T-20)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bus.connected = true;
    useSessionStore.setState({ sessions: [session], activeSessionId: 's1' });
    useSessionStore.getState().enqueueUserAction('Click A');
    useSessionStore.getState().enqueueUserAction('Click B');
  });

  it('sends every queued action as a user message once streaming stops', () => {
    const addMessage = vi.fn();
    const { rerender } = renderHook(({ streaming }) => useQueuedUserActionFlush(streaming, addMessage, vi.fn()), { initialProps: { streaming: true } });
    expect(bus.sendMessage).not.toHaveBeenCalled();
    rerender({ streaming: false });
    expect(addMessage.mock.calls.map(([message]) => message.content)).toEqual(['Click A', 'Click B']);
    expect(bus.sendMessage).toHaveBeenCalledWith({ sessionId: 's1', content: 'Click A', personaId: 'ra-apps' });
    expect(bus.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('keeps the queue and shows a notice while the backend is offline', () => {
    bus.connected = false;
    const setRecoveryNotice = vi.fn();
    const { rerender } = renderHook(({ streaming }) => useQueuedUserActionFlush(streaming, vi.fn(), setRecoveryNotice), { initialProps: { streaming: true } });
    rerender({ streaming: false });
    expect(setRecoveryNotice).toHaveBeenCalledWith('Queued action is waiting for backend reconnect.');
    expect(bus.sendMessage).not.toHaveBeenCalled();
    expect(useSessionStore.getState().dequeueUserAction()).toBe('Click A');
  });
});

const child: ChatSession = { ...session, id: 'c1', personaId: 'worker', runtimeContext: {
  runtimeKind: 'agent-flow-branch', architectureSlotId: 'designer',
  architectureContext: { architectureRunId: 'run-1', schemaId: 'lab', schemaName: 'Lab', hostSessionId: 's1' },
} };
const subagent: ChatSession = { ...session, id: 'sub1', runtimeContext: { runtimeKind: 'subagent', parentSessionId: 's1' } };

function flush(setRecoveryNotice = vi.fn(), addMessage = vi.fn()) {
  const { rerender } = renderHook(({ streaming }) => useQueuedUserActionFlush(streaming, addMessage, setRecoveryNotice),
    { initialProps: { streaming: true } });
  rerender({ streaming: false });
  return { setRecoveryNotice, addMessage };
}

describe('useQueuedUserActionFlush workflow guard (T-21)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bus.connected = true;
    useSessionStore.setState({ sessions: [session, child, subagent], activeSessionId: 'c1', pendingUserActions: [] });
  });

  const queueTwo = () => {
    useSessionStore.getState().enqueueUserAction('Click A');
    useSessionStore.getState().enqueueUserAction('Click B');
  };

  it('drops queued actions in a workflow child with one notice and no send', () => {
    queueTwo();
    const { setRecoveryNotice, addMessage } = flush();
    expect(addMessage).not.toHaveBeenCalled();
    expect(bus.sendMessage).not.toHaveBeenCalled();
    expect(useSessionStore.getState().pendingUserActions).toEqual([]);
    expect(setRecoveryNotice.mock.calls).toEqual([['Queued action was not sent: this is a workflow step. Send it in the host chat.']]);
  });

  it('keeps the queue in order while the active session record is not loaded', () => {
    queueTwo();
    useSessionStore.setState({ activeSessionId: 'missing' });
    const { setRecoveryNotice, addMessage } = flush();
    expect(addMessage).not.toHaveBeenCalled();
    expect(bus.sendMessage).not.toHaveBeenCalled();
    expect(useSessionStore.getState().pendingUserActions).toEqual(['Click A', 'Click B']);
    expect(setRecoveryNotice.mock.calls).toEqual([['Queued action is waiting for the session to load.']]);
  });

  it('sets no notice for a child or an unknown session when the queue is empty', () => {
    expect(flush().setRecoveryNotice).not.toHaveBeenCalled();
    useSessionStore.setState({ activeSessionId: 'missing' });
    expect(flush().setRecoveryNotice).not.toHaveBeenCalled();
  });

  it('flushes a subagent session as a host', () => {
    queueTwo();
    useSessionStore.setState({ activeSessionId: 'sub1' });
    flush();
    expect(bus.sendMessage).toHaveBeenCalledTimes(2);
    expect(bus.sendMessage).toHaveBeenCalledWith({ sessionId: 'sub1', content: 'Click A', personaId: 'ra-apps' });
  });

  it('checks the backend connection before the workflow guard', () => {
    queueTwo();
    bus.connected = false;
    const { setRecoveryNotice } = flush();
    expect(setRecoveryNotice.mock.calls).toEqual([['Queued action is waiting for backend reconnect.']]);
    expect(useSessionStore.getState().pendingUserActions).toEqual(['Click A', 'Click B']);
  });
});

describe('useQueuedUserActionFlush across a chat switch (T-22 premise check)', () => {
  it('does not send chat A queued actions to chat B: switching clears the queue first', () => {
    vi.clearAllMocks();
    bus.connected = true;
    const other: ChatSession = { ...session, id: 's2' };
    useSessionStore.setState({ sessions: [session, other], activeSessionId: 's1', pendingUserActions: [] });
    useSessionStore.getState().enqueueUserAction('Click A');
    const addMessage = vi.fn();
    const { rerender } = renderHook(({ streaming }) => useQueuedUserActionFlush(streaming, addMessage, vi.fn()),
      { initialProps: { streaming: true } });
    useSessionStore.getState().setActiveSession('s2');
    rerender({ streaming: false });
    expect(bus.sendMessage).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
    expect(useSessionStore.getState().pendingUserActions).toEqual([]);
  });
});
