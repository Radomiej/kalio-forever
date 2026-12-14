import type { SessionRuntimeContext } from '@kalio/types';

/**
 * T-17 (docs/spec/workflow-child-read-only.md §12.1): workflow branch/root sessions are read-only for users.
 * Sync note: the web copy lives in apps/kalio-web/src/features/sessions/architectureSessionContext.ts
 * (`isWorkflowChildRuntimeContext`); change both together.
 */
export function isWorkflowChildRuntimeContext(runtimeContext: SessionRuntimeContext | null | undefined): boolean {
  const kind = runtimeContext?.runtimeKind;
  if (kind === 'agent-flow-branch' || kind === 'agent-flow-root') return true;
  if (kind) return false; // An explicit chat / subagent / cli-agent kind wins over inherited workflow fields.
  // TODO: legacy fallback — children created before runtimeKind was persisted carry only these fields.
  const context = runtimeContext?.architectureContext;
  return nonEmpty(runtimeContext?.architectureSlotId)
    || nonEmpty(context?.architectureRunId)
    || nonEmpty(context?.roleSlotId)
    || context?.sessionSurface === 'conversation-branch'
    || context?.sessionSurface === 'technical-node';
}

export const WORKFLOW_CHILD_READ_ONLY_MESSAGE = 'This is a workflow step. Send messages in the host chat.';

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}
