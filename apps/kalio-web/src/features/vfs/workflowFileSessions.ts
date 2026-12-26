import type { ChatSession } from '@kalio/types';

/**
 * Sessions, besides the open one, whose files belong to the open conversation.
 * A workflow writes into its own hidden root session, and its steps share that session's files.
 */
export function workflowFileSessionIds(sessions: readonly ChatSession[], sessionId: string | null): string[] {
  if (!sessionId) return [];
  const shared = sessions.find((session) => session.id === sessionId)?.runtimeContext?.vfsSessionId;
  const ids = sessions
    .filter((session) => session.parentSessionId === sessionId && session.runtimeContext?.runtimeKind === 'agent-flow-root')
    .map((session) => session.id);
  if (shared && shared !== sessionId) ids.push(shared);
  return [...new Set(ids)];
}
