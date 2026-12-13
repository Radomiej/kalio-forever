import { useMemo } from 'react';
import type { ChatMessage, ResponseAttribution } from '@kalio/types';
import { useSessionStore } from '../store/sessionStore';
import { ResponseModelBadge, ResponseModelBadges } from './ResponseModelBadge';
import { collectResponseAttributions } from './responseAttribution';

const NO_MESSAGES: ChatMessage[] = [];
const NO_ATTRIBUTIONS_KEY = '[]';

/**
 * Subscribes to a serialized attribution list instead of the message array, so a badge only re-renders
 * when its own scope's attributions change (not on every streamed chunk of the session).
 */
function useScopedAttributions(sessionId?: string | null, turnId?: string | null): ResponseAttribution[] {
  const key = useSessionStore((state) => {
    const messages = (sessionId ? state.sessionMessages[sessionId] : undefined) ?? NO_MESSAGES;
    const scoped = turnId ? messages.filter((message) => message.turnId === turnId) : messages;
    return JSON.stringify(collectResponseAttributions(scoped));
  }) ?? NO_ATTRIBUTIONS_KEY;
  return useMemo(() => JSON.parse(key) as ResponseAttribution[], [key]);
}

/** Backend-recorded attributions for a session (optionally one turn), rebuilt from the session store. */
export function useSessionResponseAttributions(sessionId?: string | null, turnId?: string | null): ResponseAttribution[] {
  return useScopedAttributions(sessionId, turnId);
}

/** Badge(s) for a child/branch session or one of its turns; renders nothing until attribution is known. */
export function SessionResponseBadges({ sessionId, turnId, latestOnly = false, className }: {
  sessionId?: string | null;
  turnId?: string | null;
  /** Child sessions report the model that produced their latest reply, not every historical model. */
  latestOnly?: boolean;
  className?: string;
}) {
  const attributions = useScopedAttributions(sessionId, turnId);
  // collectResponseAttributions orders by latest occurrence, so its last entry is the latest attributed message's.
  if (latestOnly) return <ResponseModelBadge attribution={attributions[attributions.length - 1]} className={className} />;
  return <ResponseModelBadges attributions={attributions} className={className} />;
}
