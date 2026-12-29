import { useRef, useState, type MouseEvent } from 'react';
import type { ChatSession } from '@kalio/types';
import { apiClient } from '../../services/apiClient';
import { useAgentStore } from '../../store/agentStore';
import { useSessionStore } from '../../store/sessionStore';

/** Rename, delete, archive and restore of one chat in the list. A failure keeps the chat and is shown to the user. */
export function useSessionRowActions(onRestored: (id: string) => void) {
  const addSession = useSessionStore((s) => s.addSession);
  const removeSession = useSessionStore((s) => s.removeSession);
  const updateSession = useSessionStore((s) => s.updateSession);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const renameRef = useRef<HTMLInputElement>(null);

  const run = async (action: 'delete' | 'archive' | 'restore' | 'rename', work: () => Promise<void>) => {
    setActionError(null);
    try {
      await work();
    } catch (err) {
      console.error(`[SessionPanel] ${action} failed`, err);
      setActionError(`Could not ${action} the chat. Try again.`);
    }
  };

  const forget = (id: string) => {
    removeSession(id);
    useAgentStore.getState().setPendingConfirmation(id, null);
    useAgentStore.getState().setPendingBudgetApproval?.(id, null);
    useAgentStore.getState().clearSessionStatusSnapshot(id);
  };

  return {
    actionError,
    dismissActionError: () => setActionError(null),
    renamingId,
    renameValue,
    renameRef,
    onCancelRename: () => setRenamingId(null),
    onRenameValueChange: setRenameValue,
    onStartRename: (e: MouseEvent, session: ChatSession) => {
      e.stopPropagation();
      setRenamingId(session.id);
      setRenameValue(session.title);
      setTimeout(() => renameRef.current?.focus(), 0);
    },
    onCommitRename: async (id: string) => {
      const title = renameValue.trim();
      if (title) {
        await run('rename', async () => {
          await apiClient.patch(`/api/sessions/${id}`, { title });
          updateSession(id, { title });
        });
      }
      setRenamingId(null);
    },
    onDeleteSession: (e: MouseEvent, id: string) => {
      e.stopPropagation();
      return run('delete', async () => { await apiClient.delete(`/api/sessions/${id}`); forget(id); });
    },
    onArchiveSession: (e: MouseEvent, id: string) => {
      e.stopPropagation();
      return run('archive', async () => { await apiClient.post(`/api/sessions/${id}/archive`); forget(id); });
    },
    onRestoreSession: (e: MouseEvent, session: ChatSession) => {
      e.stopPropagation();
      return run('restore', async () => {
        await apiClient.post(`/api/sessions/${session.id}/restore`);
        onRestored(session.id);
        addSession(session);
      });
    },
  };
}
