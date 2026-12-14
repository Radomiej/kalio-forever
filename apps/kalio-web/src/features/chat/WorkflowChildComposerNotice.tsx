import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import type { ChatSession } from '@kalio/types';
import { apiClient } from '../../services/apiClient';
import { useSessionStore } from '../../store/sessionStore';
import { activateConversationSession } from './activeConversationSession';
import { architectureContextStringField, resolveWorkflowHostSession } from '../sessions/architectureSessionContext';

interface WorkflowChildComposerNoticeProps {
  session: ChatSession;
  isStreaming: boolean;
  queuedDepth: number;
  onStop: () => void;
}

type HostState = { status: 'resolving' } | { status: 'found'; host: ChatSession } | { status: 'missing' };

async function lookupSession(sessionId: string): Promise<ChatSession | null> {
  const known = useSessionStore.getState().sessions.find((item) => item.id === sessionId);
  if (known) return known;
  try {
    return (await apiClient.get<ChatSession>(`/api/sessions/${encodeURIComponent(sessionId)}`)).data;
  } catch (err: unknown) {
    if (isAxiosError(err) && err.response?.status === 404) return null;
    console.error('[WorkflowChildComposerNotice] host session lookup failed', sessionId, err instanceof Error ? err : new Error(String(err)));
    return null;
  }
}

/** T-17 (docs/spec/workflow-child-read-only.md): replaces the composer in a workflow child session. */
export function WorkflowChildComposerNotice({ session, isStreaming, queuedDepth, onStop }: WorkflowChildComposerNoticeProps) {
  const [hostState, setHostState] = useState<HostState>({ status: 'resolving' });
  const schemaName = architectureContextStringField(session, 'schemaName')
    ?? architectureContextStringField(session, 'schemaId') ?? 'workflow';

  useEffect(() => {
    let cancelled = false;
    setHostState({ status: 'resolving' });
    void resolveWorkflowHostSession(session, lookupSession).then((host) => {
      if (!cancelled) setHostState(host ? { status: 'found', host } : { status: 'missing' });
    });
    return () => { cancelled = true; };
  }, [session]);

  const openHost = (host: ChatSession) => {
    const store = useSessionStore.getState();
    // A host fetched by id joins the list first, so its own composer is not stuck in the "unknown" state.
    if (!store.sessions.some((item) => item.id === host.id)) store.addSession(host);
    void activateConversationSession({
      sessionId: host.id,
      sessions: useSessionStore.getState().sessions,
      setActiveSession: store.setActiveSession,
      reason: 'select',
    }).catch((err: unknown) => {
      console.error('[WorkflowChildComposerNotice] failed to open host chat', err instanceof Error ? err : new Error(String(err)));
    });
  };

  return (
    <div className="border-t border-base-300 bg-base-200/60 px-4 py-3 text-sm" data-testid="workflow-child-composer-notice">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p><strong>Step of workflow {schemaName} (read-only).</strong> Follow the run and send new messages in the host chat.</p>
          {hostState.status === 'missing' && (
            <p className="text-base-content/60" data-testid="workflow-child-no-host">Open it from the host conversation in the session list.</p>
          )}
          {queuedDepth > 0 && <p className="text-base-content/60">{queuedDepth} queued</p>}
        </div>
        {hostState.status === 'found' && (
          <button type="button" className="btn btn-sm btn-primary" data-testid="workflow-child-open-host"
            onClick={() => openHost(hostState.host)}>
            Open host chat
          </button>
        )}
        {isStreaming && (
          <button type="button" className="btn btn-sm btn-error" data-testid="chat-stop-btn" aria-label="Stop agent" onClick={onStop}>
            Stop
          </button>
        )}
      </div>
    </div>
  );
}
