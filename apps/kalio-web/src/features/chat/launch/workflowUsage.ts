import type { ChatSession } from '@kalio/types';

/** Host sessions started per workflow schema (child/technical sessions are not user picks). */
export function countWorkflowUse(sessions: readonly ChatSession[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const session of sessions) {
    if (session.parentSessionId) continue;
    const schemaId = session.runtimeContext?.architectureContext?.schemaId;
    if (typeof schemaId === 'string' && schemaId) counts[schemaId] = (counts[schemaId] ?? 0) + 1;
  }
  return counts;
}

/** Most used first; stable, so ties and never-used options keep their current order. */
export function sortWorkflowOptionsByUse<T extends { id: string }>(
  options: readonly T[],
  counts: Record<string, number>,
): T[] {
  return [...options].sort((left, right) => (counts[right.id] ?? 0) - (counts[left.id] ?? 0));
}