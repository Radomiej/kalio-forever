import { useEffect, useRef } from 'react';
import { nanoid } from 'nanoid';
import type { ChatMessage } from '@kalio/types';
import { eventBus } from '../../../services/eventBus';
import { useSessionStore } from '../../../store/sessionStore';
import { workflowComposerAccess } from '../../sessions/architectureSessionContext';

export const QUEUED_ACTION_CHILD_DROPPED = 'Queued action was not sent: this is a workflow step. Send it in the host chat.';
export const QUEUED_ACTION_SESSION_LOADING = 'Queued action is waiting for the session to load.';

/** Sends queued RA-App user actions once the agent stops streaming (extracted from ChatInterface, T-20). */
export function useQueuedUserActionFlush(
  isStreamingForActiveSession: boolean,
  addMessage: (message: ChatMessage) => void,
  setRecoveryNotice: (notice: string | null) => void,
): void {
  const prevStreamingRef = useRef(isStreamingForActiveSession);
  useEffect(() => {
    if (prevStreamingRef.current && !isStreamingForActiveSession) {
      const { dequeueUserAction, activeSessionId: sid, sessions, pendingUserActions } = useSessionStore.getState();
      if (!eventBus.connected) {
        setRecoveryNotice('Queued action is waiting for backend reconnect.');
        prevStreamingRef.current = isStreamingForActiveSession;
        return;
      }
      // T-21: the same workflow guard as the composer; a child never sends, an unloaded record waits.
      const access = pendingUserActions.length > 0 ? workflowComposerAccess(sid, sessions) : 'host';
      if (access !== 'host') {
        if (access === 'child') while (dequeueUserAction() !== undefined);
        setRecoveryNotice(access === 'child' ? QUEUED_ACTION_CHILD_DROPPED : QUEUED_ACTION_SESSION_LOADING);
        prevStreamingRef.current = isStreamingForActiveSession;
        return;
      }
      let action = dequeueUserAction();
      while (action && sid) {
        const session = sessions.find((s) => s.id === sid);
        if (session) {
          const userMsg: ChatMessage = {
            id: nanoid(),
            sessionId: sid,
            role: 'user',
            content: action,
            createdAt: Date.now(),
          };
          addMessage(userMsg);
          if (!eventBus.sendMessage({ sessionId: sid, content: action, personaId: session.personaId })) {
            setRecoveryNotice('Backend connection is offline. Retry the queued action after reconnect.');
          }
        }
        action = dequeueUserAction();
      }
    }
    prevStreamingRef.current = isStreamingForActiveSession;
  }, [isStreamingForActiveSession, addMessage, setRecoveryNotice]);
}
