import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouteDecisionRequest } from '@kalio/types';
import { ROUTE_DECISION_STALE_NOTICE, useRouteDecisions } from './useRouteDecisions';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  changed: [] as (() => void)[],
  reconnect: [] as (() => void)[],
}));
vi.mock('../../services/apiClient', () => ({ apiClient: { get: mocks.get, post: mocks.post } }));
vi.mock('../../services/eventBus', () => ({
  eventBus: {
    onRouteDecisionChanged: vi.fn((handler: () => void) => {
      mocks.changed.push(handler);
      return () => { mocks.changed = mocks.changed.filter((candidate) => candidate !== handler); };
    }),
    onReconnect: vi.fn((handler: () => void) => {
      mocks.reconnect.push(handler);
      return () => { mocks.reconnect = mocks.reconnect.filter((candidate) => candidate !== handler); };
    }),
  },
}));

const decision: RouteDecisionRequest = {
  id: 'rd-1', sessionId: 's-1', architectureRunId: 'arch-1', routerNodeId: 'router', routerLabel: 'Router',
  question: 'Where next?', options: [{ id: 'fix', label: 'Fix' }], revision: 2, requestedAt: 1,
};

function conflict(): AxiosError {
  const headers = new AxiosHeaders();
  return new AxiosError('conflict', 'ERR_BAD_REQUEST', { headers }, undefined, {
    status: 409, statusText: 'Conflict', headers: {}, config: { headers }, data: { code: 'ROUTE_DECISION_STALE' },
  });
}

describe('useRouteDecisions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.changed = [];
    mocks.reconnect = [];
    mocks.get.mockResolvedValue({ data: [] });
  });

  it('loads on mount and refetches on the change event, reconnect and window focus', async () => {
    const { result, unmount } = renderHook(() => useRouteDecisions());
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    expect(mocks.get).toHaveBeenCalledWith('/api/hitl/route-decisions');
    expect(result.current.decisions).toEqual([]);

    mocks.get.mockResolvedValue({ data: [decision] });
    act(() => mocks.changed.forEach((handler) => handler()));
    await waitFor(() => expect(result.current.decisions).toEqual([decision]));

    act(() => mocks.reconnect.forEach((handler) => handler()));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(4));

    unmount();
    expect(mocks.changed).toHaveLength(0);
    expect(mocks.reconnect).toHaveLength(0);
  });

  it('posts the answer and refetches', async () => {
    mocks.get.mockResolvedValue({ data: [decision] });
    mocks.post.mockResolvedValue({ data: { status: 'resumed' } });
    const { result } = renderHook(() => useRouteDecisions());
    await waitFor(() => expect(result.current.decisions).toHaveLength(1));

    mocks.get.mockResolvedValue({ data: [] });
    await act(() => result.current.answer('rd-1', 2, 'fix'));

    expect(mocks.post).toHaveBeenCalledWith('/api/hitl/route-decisions/rd-1/answer', { revision: 2, optionId: 'fix' });
    expect(result.current.decisions).toEqual([]);
    expect(result.current.submittingId).toBeNull();
    expect(result.current.notice).toBeNull();
  });

  it('turns a 409 into an already-decided notice and a refresh', async () => {
    mocks.get.mockResolvedValue({ data: [decision] });
    mocks.post.mockRejectedValue(conflict());
    const { result } = renderHook(() => useRouteDecisions());
    await waitFor(() => expect(result.current.decisions).toHaveLength(1));

    mocks.get.mockResolvedValue({ data: [] });
    await act(() => result.current.answer('rd-1', 2, 'fix'));

    expect(result.current.notice).toBe(ROUTE_DECISION_STALE_NOTICE);
    expect(result.current.decisions).toEqual([]);
  });
});
