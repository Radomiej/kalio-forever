import type { SessionSnapshot, Snapshot } from '../protocol';
import { FOLLOW_UP_DEMO_HINT } from './threadComposerModel';

export const previewClient = { sendMessage: () => Promise.reject(new Error(FOLLOW_UP_DEMO_HINT)) };
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const previewSnapshot: Snapshot = { instance: { id: 'preview-instance', name: 'Studio workstation' }, sessions: [
  { id: 's1', title: 'Review authentication flow', active: true, project: 'kalio-web', persona: 'Architect', updatedAt: minutesAgo(2) },
  { id: 's3', title: 'Inspect child task', active: true, project: 'kalio-web', persona: 'Researcher', parentSessionId: 's1', updatedAt: minutesAgo(3) },
  { id: 's2', title: 'Mobile relay design', active: false, project: 'remote-client', persona: 'Developer', updatedAt: minutesAgo(60 * 26) },
], approvals: [] };

const previewSession: SessionSnapshot = { sessionId: 's1', title: 'Review authentication flow', active: true, messages: [
  { id: 'm1', role: 'user', content: 'Trace the refresh flow and identify where the session expires.', createdAt: minutesAgo(6) },
  { id: 'm2', role: 'tool_result', content: '{"path":"src/auth/session.ts","lines":148}', createdAt: minutesAgo(5) },
  { id: 'm3', role: 'assistant', content: 'The token is refreshed in **two places**:\n\n1. `session.ts` when a request returns 401\n2. `useSession` on window focus\n\nI am checking which one clears the expiry.', createdAt: minutesAgo(2) },
], graph: { available: true, runId: 'preview-run', nodes: [
  { id: 'n1', type: 'prompt', label: 'User request', status: 'complete' }, { id: 'n2', type: 'agent', label: 'Trace refresh flow', status: 'running' },
  { id: 'n3', type: 'tool', label: 'Read session.ts', status: 'waiting' },
], edges: [{ id: 'e1', source: 'n1', target: 'n2', type: 'flow' }, { id: 'e2', source: 'n2', target: 'n3', type: 'tool' }] } };

export function previewSessionFor(id: string): SessionSnapshot | null {
  if (id === previewSession.sessionId) return previewSession;
  const item = previewSnapshot.sessions.find(session => session.id === id);
  return item ? { sessionId: id, title: item.title, active: item.active, messages: [],
    graph: { available: false, reason: 'no_architecture_run', nodes: [], edges: [] } } : null;
}
