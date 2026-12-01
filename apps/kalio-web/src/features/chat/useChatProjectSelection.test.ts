import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '@kalio/types';
import { useProjectStore } from '../../store/projectStore';
import { useChatProjectSelection } from './useChatProjectSelection';

vi.mock('../../services/apiClient', () => ({ assignSessionProject: vi.fn() }));

const args = (activeSession: ChatSession | null) => ({
  activeSession, activeSessionId: activeSession?.id ?? null, updateSession: vi.fn(), onError: vi.fn(),
});

describe('useChatProjectSelection quick-chat project', () => {
  afterEach(() => useProjectStore.setState({ projects: [], pendingLaunchProjectId: null }));

  it('preselects the project requested from the sidebar while no session is active', () => {
    useProjectStore.setState({
      projects: [{ id: 'p1', name: 'P', path: 'E:/repo', kind: 'workspace', isSystem: false, createdAt: 1, updatedAt: 1 }],
      pendingLaunchProjectId: 'p1',
    });
    const { result } = renderHook(() => useChatProjectSelection(args(null)));
    expect(result.current.projectId).toBe('p1');
    expect(result.current.projectPath).toBe('E:/repo');
  });

  it('falls back to no project and clears the request once a session is active', () => {
    useProjectStore.setState({ pendingLaunchProjectId: 'p1' });
    const session = { id: 's', personaId: 'default', title: 't', createdAt: 1, updatedAt: 1 } as ChatSession;
    const { result } = renderHook(() => useChatProjectSelection(args(session)));
    expect(result.current.projectId).toBe('system:none');
    expect(useProjectStore.getState().pendingLaunchProjectId).toBeNull();
    act(() => undefined);
  });
});
