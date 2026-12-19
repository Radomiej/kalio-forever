// Harness approval rules (docs/spec/blender-render-tool.md §5). Pure functions, unit-tested.

export const RENDER_CAP_PER_VISIT = 3;
export const RENDER_CAP_MESSAGE = 'Render cap reached for this visit; hand over to the judge now.';

/**
 * request: { type, toolName, sessionId }
 * run: { sessionIds: Set<string>, visitIndex: number, approvals: Map<string, number> } keyed by approvalKey(sessionId, visitIndex),
 * so parallel specialists (separate branch sessions) each get their own cap per judge visit (spec §12 C5).
 * Returns { action: 'approve' } | { action: 'deny', message } | { action: 'leave_pending' }.
 */
export const approvalKey = (sessionId, visitIndex) => `${sessionId}#${visitIndex}`;

export function decideConfirmation(request, run) {
  if (request?.type !== 'tool_confirmation') return { action: 'leave_pending' };
  if (request.toolName !== 'blender_render') return { action: 'leave_pending' };
  if (!run.sessionIds.has(request.sessionId)) return { action: 'leave_pending' };
  const used = run.approvals.get(approvalKey(request.sessionId, run.visitIndex)) ?? 0;
  if (used >= RENDER_CAP_PER_VISIT) return { action: 'deny', message: RENDER_CAP_MESSAGE };
  return { action: 'approve' };
}

/**
 * Refuses anything but the managed QA stack on the isolated QA database.
 * state: scripts/stack-manager.mjs state ({ backendPort, databasePath }). Returns the loopback origin.
 */
export function assertQaStack(state) {
  if (!state || !Number.isInteger(state.backendPort) || typeof state.databasePath !== 'string') {
    throw new Error('Refusing to run: no managed QA stack state found (start one with scripts/stack-manager.mjs).');
  }
  const file = state.databasePath.split(/[\\/]/).at(-1);
  if (file !== 'kalio-qa.db') throw new Error(`Refusing to run: QA stack required, database is ${file}.`);
  if (state.backendPort < 1 || state.backendPort > 65535) throw new Error('Refusing to run: QA stack port is invalid.');
  return `http://127.0.0.1:${state.backendPort}`;
}
