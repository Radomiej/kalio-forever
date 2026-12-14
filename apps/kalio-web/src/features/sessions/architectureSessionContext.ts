import type {
  ArchitectureRuntimeContext,
  ChatSession,
  WorkflowConversationVisibility,
  WorkflowSessionSurface,
} from '@kalio/types';

export function architectureContextForSession(
  session: ChatSession,
): ArchitectureRuntimeContext | undefined {
  const context = session.runtimeContext?.architectureContext;
  return context && typeof context === 'object' && !Array.isArray(context)
    ? context
    : undefined;
}

export function architectureSessionSurfaceForSession(
  session: ChatSession,
): WorkflowSessionSurface | undefined {
  const value = architectureContextForSession(session)?.sessionSurface;
  return value === 'host-envelope' || value === 'conversation-branch' || value === 'technical-node'
    ? value
    : undefined;
}

export function architectureConversationVisibilityForSession(
  session: ChatSession,
): WorkflowConversationVisibility | undefined {
  const value = architectureContextForSession(session)?.conversationVisibility;
  return value === 'visible' || value === 'hidden'
    ? value
    : undefined;
}

export function architectureContextStringField(
  session: ChatSession,
  key: keyof ArchitectureRuntimeContext,
): string | undefined {
  const value = architectureContextForSession(session)?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

// T-17 (docs/spec/workflow-child-read-only.md §12.1). Sync note: the backend copy of this rule is
// apps/kalio-api/src/common/utils/workflow-child-session.util.ts (isWorkflowChildRuntimeContext); change both together.
export function isWorkflowChildRuntimeContext(runtimeContext: ChatSession['runtimeContext'] | null | undefined): boolean {
  const kind = runtimeContext?.runtimeKind;
  if (kind === 'agent-flow-branch' || kind === 'agent-flow-root') return true;
  if (kind) return false;
  // TODO: legacy fallback — children created before runtimeKind was persisted carry only these fields.
  const context = runtimeContext?.architectureContext;
  return Boolean(nonEmpty(runtimeContext?.architectureSlotId) || nonEmpty(context?.architectureRunId) || nonEmpty(context?.roleSlotId))
    || context?.sessionSurface === 'conversation-branch' || context?.sessionSurface === 'technical-node';
}

export type WorkflowComposerAccess = 'host' | 'child' | 'unknown';

/** `unknown`: a session id is active but its record is not loaded yet (the F5 window). Sends are refused then. */
export function workflowComposerAccess(sessionId: string | null, sessions: readonly ChatSession[]): WorkflowComposerAccess {
  if (!sessionId) return 'host';
  const session = sessions.find((item) => item.id === sessionId);
  if (!session) return 'unknown';
  return isWorkflowChildRuntimeContext(session.runtimeContext) ? 'child' : 'host';
}

export const WORKFLOW_CHILD_SEND_REFUSED = 'This is a workflow step. Send messages in the host chat.';
export const SESSION_LOADING_SEND_REFUSED = 'Session is still loading. Try again in a moment.';

const MAX_HOST_HOPS = 3;

/** The chat that hosts a workflow child: follows hostSessionId (then parent) while the target is itself a child. */
export async function resolveWorkflowHostSession(
  child: ChatSession,
  lookup: (sessionId: string) => Promise<ChatSession | null>,
): Promise<ChatSession | null> {
  const seen = new Set([child.id]);
  let current = child;
  for (let hop = 0; hop < MAX_HOST_HOPS; hop += 1) {
    const nextId = nonEmpty(current.runtimeContext?.architectureContext?.hostSessionId)
      ?? nonEmpty(current.parentSessionId) ?? nonEmpty(current.runtimeContext?.parentSessionId);
    if (!nextId || seen.has(nextId)) return null;
    seen.add(nextId);
    const next = await lookup(nextId);
    if (!next) return null;
    if (!isWorkflowChildRuntimeContext(next.runtimeContext)) return next;
    current = next;
  }
  return null;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}
