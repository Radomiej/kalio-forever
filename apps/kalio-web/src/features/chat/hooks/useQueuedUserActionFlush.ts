import { useEffect, useRef } from 'react';
import { nanoid } from 'nanoid';
import type { ChatMessage } from '@kalio/types';
import { eventBus } from '../../../services/eventBus';
import { useSessionStore } from '../../../store/sessionStore';

/** Sends queued RA-App user actions once the agent stops streaming (extracted from ChatInterface, T-20). */
export function useQueuedUserActionFlush(
  isStreamingForActiveSession: boolean,
  addMessage: (message: ChatMessage) => void,
  setRecoveryNotice: (notice: string | null) => void,
): void {
  const prevStreamingRef = useRef(isStreamingForActiveSession);
  useEffect(() => {
    if (prevStreamingRef.current && !isStreamingForActiveSession) {
      const { dequeueUserAction, activeSessionId: sid, sessions } = useSessionStore.getState();
      if (!eventBus.connected) {
        setRecoveryNotice('Queued action is waiting for backend reconnect.');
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
