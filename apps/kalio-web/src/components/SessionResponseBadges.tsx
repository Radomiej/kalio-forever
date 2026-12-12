import { useMemo } from 'react';
import type { ChatMessage, ResponseAttribution } from '@kalio/types';
import { useSessionStore } from '../store/sessionStore';
import { ResponseModelBadge, ResponseModelBadges } from './ResponseModelBadge';
import { collectResponseAttributions, latestResponseAttribution } from './responseAttribution';

const NO_MESSAGES: ChatMessage[] = [];

function useScopedMessages(sessionId?: string | null, turnId?: string | null): ChatMessage[] {
  const messages = useSessionStore((state) => (sessionId ? state.sessionMessages[sessionId] : undefined)) ?? NO_MESSAGES;
  return useMemo(() => (turnId ? messages.filter((message) => message.turnId === turnId) : messages), [messages, turnId]);
}

/** Backend-recorded attributions for a session (optionally one turn), rebuilt from the session store. */
export function useSessionResponseAttributions(sessionId?: string | null, turnId?: string | null): ResponseAttribution[] {
  const scoped = useScopedMessages(sessionId, turnId);
  return useMemo(() => collectResponseAttributions(scoped), [scoped]);
}

/** Badge(s) for a child/branch session or one of its turns; renders nothing until attribution is known. */
export function SessionResponseBadges({ sessionId, turnId, latestOnly = false, className }: {
  sessionId?: string | null;
  turnId?: string | null;
  /** Child sessions report the model that produced their latest reply, not every historical model. */
  latestOnly?: boolean;
  className?: string;
}) {
  const scoped = useScopedMessages(sessionId, turnId);
  if (latestOnly) return <ResponseModelBadge attribution={latestResponseAttribution(scoped)} className={className} />;
  return <ResponseModelBadges attributions={collectResponseAttributions(scoped)} className={className} />;
}
