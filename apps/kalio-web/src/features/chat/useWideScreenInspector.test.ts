import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAgentStore } from '../../store/agentStore';
import { useWideScreenInspector } from './useWideScreenInspector';

function mockWidth(matches: boolean) {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches }));
}

describe('useWideScreenInspector', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useAgentStore.setState({ canvasOpen: false });
  });

  it('opens the Inspector on wide screens', () => {
    useAgentStore.setState({ canvasOpen: false });
    mockWidth(true);
    renderHook(() => useWideScreenInspector());
    expect(useAgentStore.getState().canvasOpen).toBe(true);
  });

  it('leaves the Inspector closed on narrower screens', () => {
    useAgentStore.setState({ canvasOpen: false });
    mockWidth(false);
    renderHook(() => useWideScreenInspector());
    expect(useAgentStore.getState().canvasOpen).toBe(false);
  });
});
