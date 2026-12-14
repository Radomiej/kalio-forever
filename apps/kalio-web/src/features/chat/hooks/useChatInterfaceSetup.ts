import { useCallback, useEffect, useState } from 'react';
import type { ConversationTitleSettings } from '@kalio/types';
import type { LlmActivity } from '../../../store/agentStore';
import { apiClient } from '../../../services/apiClient';
import { useSessionStore } from '../../../store/sessionStore';
import { useSettingsStore } from '../../settings/settingsStore';
import { getArchitectureSchemas } from '../../architect/architect.api';
import { ARCHITECTURE_REGISTRY_CHANGED_EVENT } from '../../architect/architectureRegistryEvents';
import type { ArchitectSchema } from '../../architect/architect.types';
import { shouldRequestGeneratedTitle } from '../chatSessionTitle.utils';

/** Workflow schemas for the composer, reloaded when the registry changes (extracted from ChatInterface, T-20). */
export function useArchitectureRegistry() {
  const [architectures, setArchitectures] = useState<ArchitectSchema[]>([]);
  const [selectedArchitectureId, setSelectedArchitectureId] = useState('single-chat');

  const refreshArchitectures = useCallback(() => {
    getArchitectureSchemas()
      .then((schemas) => {
        setArchitectures(schemas);
        setSelectedArchitectureId((current) => (
          current === 'single-chat' || schemas.some((schema) => schema.id === current)
            ? current
            : 'single-chat'
        ));
      })
      .catch((err: unknown) => console.error('[ChatInterface] architecture registry load failed', err));
  }, []);

  useEffect(() => {
    refreshArchitectures();
  }, [refreshArchitectures]);

  useEffect(() => {
    window.addEventListener(ARCHITECTURE_REGISTRY_CHANGED_EVENT, refreshArchitectures);
    return () => window.removeEventListener(ARCHITECTURE_REGISTRY_CHANGED_EVENT, refreshArchitectures);
  }, [refreshArchitectures]);

  return { architectures, selectedArchitectureId, setSelectedArchitectureId };
}

interface ConversationTitleDeps {
  addLlmActivity: (activity: LlmActivity) => void;
  updateLlmActivity: (id: string, patch: Partial<LlmActivity>) => void;
}

/** Loads title settings and requests a generated title when the rules say so (extracted from ChatInterface, T-20). */
export function useConversationTitle({ addLlmActivity, updateLlmActivity }: ConversationTitleDeps) {
  const conversationTitleSettings = useSettingsStore((state) => state.conversationTitleSettings);
  const setConversationTitleSettings = useSettingsStore((state) => state.setConversationTitleSettings);

  useEffect(() => {
    apiClient
      .get<ConversationTitleSettings>('/api/credentials/settings/conversation-title')
      .then((response) => setConversationTitleSettings(response.data))
      .catch((err: unknown) => console.error('[ChatInterface] conversation title settings load failed', err));
  }, [setConversationTitleSettings]);

  return useCallback((sessionId: string | null) => {
    const {
      sessions,
      activeSessionId: currentActiveSessionId,
      messages: sessionMessages,
    } = useSessionStore.getState();

    if (!sessionId || sessionId !== currentActiveSessionId) {
      return;
    }

    const session = sessions.find((item) => item.id === sessionId);
    if (!session || !shouldRequestGeneratedTitle(session.title, sessionMessages, conversationTitleSettings)) {
      return;
    }

    addLlmActivity({ id: 'title-gen', label: 'Generating title...', status: 'running', startedAt: Date.now() });
    apiClient.post<{ title: string }>(`/api/sessions/${sessionId}/generate-title`)
      .then((response) => {
        const data = response.data;
        useSessionStore.getState().updateSession(sessionId, { title: data.title });
        updateLlmActivity('title-gen', { status: 'done', finishedAt: Date.now() });
      })
      .catch((err: unknown) => {
        console.error('[ChatInterface] title generation failed', err instanceof Error ? err : new Error(String(err)));
        updateLlmActivity('title-gen', { status: 'error', finishedAt: Date.now() });
      });
  }, [addLlmActivity, conversationTitleSettings, updateLlmActivity]);
}
