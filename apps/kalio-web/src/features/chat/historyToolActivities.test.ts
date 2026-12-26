import type { ChatMessage } from '@kalio/types';
import { describe, expect, it } from 'vitest';
import type { ToolActivity } from '../../store/agentStore';
import { withLatestTurnToolHistory } from './historyToolActivities';

const message = (overrides: Partial<ChatMessage>) => ({
  id: 'm', sessionId: 's1', role: 'assistant', content: '', createdAt: 1, ...overrides,
}) as ChatMessage;
const call = (id: string, name: string, args: Record<string, unknown> = {}) => message({
  id: `a-${id}`, toolCalls: [{ id, name, args }], createdAt: 5,
});
const result = (id: string, content: string) => message({ id: `r-${id}`, role: 'tool_result', toolCallId: id, content });
const user = (id: string) => message({ id, role: 'user' });

describe('withLatestTurnToolHistory', () => {
  it('REGRESSION: rebuilds the finished tools of the latest turn after F5', () => {
    const tools = withLatestTurnToolHistory([], [
      user('u1'), call('old', 'vfs_read'), result('old', '{}'),
      user('u2'), call('ok', 'raapp_create', { title: 'Todo' }), result('ok', '{"status":"ready"}'),
      call('bad', 'vfs_write'), result('bad', '{"toolResultStatus":"error","toolResultErrorMessage":"Disk full"}'),
    ]);

    expect(tools.map(({ callId, toolName, status }) => ({ callId, toolName, status }))).toEqual([
      { callId: 'ok', toolName: 'raapp_create', status: 'success' },
      { callId: 'bad', toolName: 'vfs_write', status: 'error' },
    ]);
    expect(tools[0]).toMatchObject({ args: { title: 'Todo' }, result: { data: { status: 'ready' } } });
    expect(tools[1]?.result?.errorMessage).toBe('Disk full');
  });

  it('keeps the live entry, and skips unfinished calls and workflow steps', () => {
    const live = { callId: 'live', toolName: 'vfs_read', args: {}, status: 'running', startedAt: 1 } as ToolActivity;
    const tools = withLatestTurnToolHistory([live], [
      user('u1'), call('live', 'vfs_read'), result('live', 'text'), call('open', 'vfs_list'),
      call('step', 'run_subagent', { architectureRunId: 'run-1' }), result('step', '{}'),
    ]);

    expect(tools).toEqual([live]);
  });

  it('does not report an empty stored result as a success', () => {
    const [tool] = withLatestTurnToolHistory([], [user('u1'), call('c', 'vfs_read'), result('c', '')]);
    expect(tool).toMatchObject({ status: 'error', result: { errorMessage: 'The result was not saved.' } });
  });
});
