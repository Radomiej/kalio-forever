import { useCallback, useEffect, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import type { RouteDecisionAnswer, RouteDecisionRequest } from '@kalio/types';
import { apiClient } from '../../services/apiClient';
import { eventBus } from '../../services/eventBus';

export interface RouteDecisionsController {
  decisions: RouteDecisionRequest[];
  submittingId: string | null;
  notice: string | null;
  answer: (id: string, revision: number, optionId: string) => Promise<void>;
}

export const ROUTE_DECISION_STALE_NOTICE = 'This decision was already made. The list was refreshed.';

/** Pending router decisions (T-74). The backend list is the only source of truth, so F5/reconnect rebuilds it. */
export function useRouteDecisions(): RouteDecisionsController {
  const [decisions, setDecisions] = useState<RouteDecisionRequest[]>([]);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const disposed = useRef(false);

  const refetch = useCallback(async () => {
    try {
      const { data } = await apiClient.get<RouteDecisionRequest[]>('/api/hitl/route-decisions');
      if (!disposed.current) setDecisions(Array.isArray(data) ? data : []);
    } catch (error: unknown) {
      console.warn('[Route decision HITL] failed to load pending decisions', error);
    }
  }, []);

  useEffect(() => {
    disposed.current = false;
    void refetch();
    const offChanged = eventBus.onRouteDecisionChanged(() => { void refetch(); });
    const offReconnect = eventBus.onReconnect(() => { void refetch(); });
    // The change event only reaches sockets watching the run's session tree, so focus also refreshes.
    const onFocus = () => { void refetch(); };
    window.addEventListener('focus', onFocus);
    return () => {
      disposed.current = true;
      offChanged();
      offReconnect();
      window.removeEventListener('focus', onFocus);
    };
  }, [refetch]);

  const answer = useCallback(async (id: string, revision: number, optionId: string) => {
    setSubmittingId(id);
    setNotice(null);
    try {
      const body: RouteDecisionAnswer = { revision, optionId };
      await apiClient.post(`/api/hitl/route-decisions/${encodeURIComponent(id)}/answer`, body);
    } catch (error: unknown) {
      if (isAxiosError(error) && error.response?.status === 409) {
        setNotice(ROUTE_DECISION_STALE_NOTICE);
      } else {
        console.error('[Route decision HITL] failed to answer decision', { id, optionId, error });
        setNotice('Could not send the decision. Try again.');
      }
    } finally {
      if (!disposed.current) setSubmittingId(null);
      await refetch();
    }
  }, [refetch]);

  return { decisions, submittingId, notice, answer };
}
