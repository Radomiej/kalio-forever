import { describe, expect, it } from 'vitest';
import type { ChatSession } from '@kalio/types';
import { workflowFileSessionIds } from './workflowFileSessions';

const session = (id: string, extra: Partial<ChatSession> = {}) => ({ id, personaId: 'p', title: id, createdAt: 1, updatedAt: 1, ...extra }) as ChatSession;
const sessions = [
  session('host'),
  session('run-1-root', { parentSessionId: 'host', runtimeContext: { runtimeKind: 'agent-flow-root' } }),
  session('run-2-root', { parentSessionId: 'other', runtimeContext: { runtimeKind: 'agent-flow-root' } }),
  session('sub', { parentSessionId: 'host', runtimeContext: { runtimeKind: 'subagent' } }),
  session('step', { parentSessionId: 'run-1-root', runtimeContext: { runtimeKind: 'agent-flow-branch', vfsSessionId: 'run-1-root' } }),
];

describe('workflowFileSessionIds', () => {
  it('returns only the workflow roots started from the open chat', () => {
    expect(workflowFileSessionIds(sessions, 'host')).toEqual(['run-1-root']);
  });

  it('returns the shared files session for a workflow step and nothing for a plain chat', () => {
    expect(workflowFileSessionIds(sessions, 'step')).toEqual(['run-1-root']);
    expect(workflowFileSessionIds(sessions, 'sub')).toEqual([]);
    expect(workflowFileSessionIds(sessions, null)).toEqual([]);
  });
});
