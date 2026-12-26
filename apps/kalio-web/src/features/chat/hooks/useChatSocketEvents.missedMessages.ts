import { useAgentStore } from '../../../store/agentStore';
import { useSessionStore } from '../../../store/sessionStore';
import { eventBus } from '../../../services/eventBus';
import { hydrateActiveConversationSession } from '../activeConversationSession';

async function reloadOpenChat(sessionId: string): Promise<void> {
  const store = useSessionStore.getState;
  if (store().activeSessionId !== sessionId) return; // Other chats are loaded when they are opened.
  await hydrateActiveConversationSession({
    mode: 'reconnect',
    sessionId,
    getActiveSessionId: () => store().activeSessionId,
    getSessions: () => store().sessions,
    getSessionMessages: (id) => store().getSessionMessages(id),
    setMessages: store().setMessages,
    setSessionHistoryMeta: (id, meta) => store().setSessionHistoryMeta(id, meta),
    setAgentTurns: store().setAgentTurns,
    getSessionAgentTurns: (id) => store().getSessionAgentTurns(id),
    getSessionActiveTurnId: (id) => store().getSessionActiveTurnId(id),
    hasActiveLoopForSession: (id) => useAgentStore.getState().hasActiveLoopForSession(id),
  });
}

/**
 * The socket sends text pieces and no user messages. A tab that joined a turn halfway (F5, lost connection)
 * has only its end, and a message sent from the phone or another tab is missing. Both are in the saved chat.
 */
export function registerMissedMessageReload(): () => void {
  const seenFromStart = new Set<string>();
  const reload = (sessionId: string) => {
    void reloadOpenChat(sessionId).catch((error: unknown) => {
      console.error('[ChatInterface] reload of missed messages failed', error instanceof Error ? error : new Error(String(error)));
    });
  };
  const offStart = eventBus.onAgentStart(({ sessionId, turnId, promptMessageId }) => {
    seenFromStart.add(turnId);
    if (promptMessageId && !useSessionStore.getState().getSessionMessages(sessionId).some((message) => message.id === promptMessageId)) {
      reload(sessionId);
    }
  });
  const offDone = eventBus.onAgentDone(({ sessionId, turnId }) => {
    if (!seenFromStart.delete(turnId)) reload(sessionId);
  });
  const offReconnect = eventBus.onReconnect(() => { seenFromStart.clear(); });
  return () => { offStart(); offDone(); offReconnect(); };
}
