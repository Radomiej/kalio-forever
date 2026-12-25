import { useEffect } from 'react';
import { useAgentStore } from '../../store/agentStore';

/** Width from which the Command Center shows the Inspector open on first load. */
export const INSPECTOR_DEFAULT_OPEN_QUERY = '(min-width: 1280px)';

/** Opens the Inspector once on mount when the screen is wide enough; the user can close it afterwards. */
export function useWideScreenInspector(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    if (window.matchMedia(INSPECTOR_DEFAULT_OPEN_QUERY).matches) {
      useAgentStore.getState().setCanvasOpen(true);
    }
  }, []);
}
