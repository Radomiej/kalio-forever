import { act, render, renderHook, screen } from '@testing-library/react';
import { StrictMode, useCallback, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '@kalio/types';
import { useSessionStore } from '../../../store/sessionStore';
import { discardedUserActionsNotice, useDiscardedUserActionNotice } from './useDiscardedUserActionNotice';
import { useQueuedUserActionFlush } from './useQueuedUserActionFlush';

const bus = vi.hoisted(() => ({ connected: true, sendMessage: vi.fn(() => true) }));
vi.mock('../../../services/eventBus', () => ({ eventBus: bus }));

const chat = (id: string): ChatSession => ({ id, personaId: 'ra-apps', title: id, createdAt: 1, updatedAt: 1 });
const ONE = '1 queued action from the previous chat was not sent. Repeat it there if still needed.';
const TWO = '2 queued actions from the previous chat were not sent. Repeat them there if still needed.';

/** The real store and both hooks in ChatInterface order: flush first, then the discard notice. */
function Harness({ streaming }: { streaming: boolean }) {
  const [notice, setNotice] = useState<string | null>(null);
  const addMessage = useCallback(() => undefined, []);
  useQueuedUserActionFlush(streaming, addMessage, setNotice);
  useDiscardedUserActionNotice(setNotice);
  return <output data-testid="notice">{notice ?? ''}</output>;
}

describe('useDiscardedUserActionNotice (T-23)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bus.connected = true;
    useSessionStore.setState({ sessions: [chat('A'), chat('B'), chat('C')], activeSessionId: 'A',
      pendingUserActions: [], discardedUserActionCount: 0 });
  });

  it('formats singular and plural copy', () => {
    expect(discardedUserActionsNotice(1)).toBe(ONE);
    expect(discardedUserActionsNotice(2)).toBe(TWO);
  });

  it('shows the notice in the new chat after a switch while A streams, and sends nothing', () => {
    const view = render(<Harness streaming />);
    useSessionStore.getState().enqueueUserAction('Click 1');
    useSessionStore.getState().enqueueUserAction('Click 2');
    act(() => useSessionStore.getState().setActiveSession('B'));
    view.rerender(<Harness streaming={false} />);
    expect(screen.getByTestId('notice')).toHaveTextContent(TWO);
    expect(bus.sendMessage).not.toHaveBeenCalled();
    expect(useSessionStore.getState().pendingUserActions).toEqual([]);
    expect(useSessionStore.getState().discardedUserActionCount).toBe(0);
  });

  it('wins over the offline flush notice set in the same commit', () => {
    bus.connected = false;
    const view = render(<Harness streaming />);
    useSessionStore.getState().enqueueUserAction('Click 1');
    act(() => {
      useSessionStore.getState().setActiveSession('B');
      view.rerender(<Harness streaming={false} />);
    });
    expect(screen.getByTestId('notice')).toHaveTextContent(ONE);
  });

  it('clears its own notice on a later switch but keeps other notices', () => {
    render(<Harness streaming={false} />);
    useSessionStore.getState().enqueueUserAction('Click 1');
    act(() => useSessionStore.getState().setActiveSession('B'));
    expect(screen.getByTestId('notice')).toHaveTextContent(ONE);
    act(() => useSessionStore.getState().setActiveSession('C'));
    expect(screen.getByTestId('notice')).toHaveTextContent('');

    const setNotice = vi.fn();
    renderHook(() => useDiscardedUserActionNotice(setNotice));
    act(() => useSessionStore.getState().setActiveSession('A'));
    const update = setNotice.mock.calls[0]?.[0] as (prev: string | null) => string | null;
    expect(update('Connection dropped. Reconnecting and preserving this session.'))
      .toBe('Connection dropped. Reconnecting and preserving this session.');
  });

  it('shows a count pending before mount once, also under StrictMode and after a remount', () => {
    useSessionStore.setState({ discardedUserActionCount: 1 });
    const setNotice = vi.fn();
    const first = renderHook(() => useDiscardedUserActionNotice(setNotice), { wrapper: StrictMode });
    expect(setNotice).toHaveBeenCalledWith(ONE);
    expect(new Set(setNotice.mock.calls.map(([value]) => value))).toEqual(new Set([ONE]));
    expect(useSessionStore.getState().discardedUserActionCount).toBe(0);
    first.unmount();
    setNotice.mockClear();
    renderHook(() => useDiscardedUserActionNotice(setNotice));
    expect(setNotice).not.toHaveBeenCalled();
  });
});
