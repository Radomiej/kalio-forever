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
