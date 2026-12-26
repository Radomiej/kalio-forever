import { describe, expect, it } from 'vitest';
import type { ChatMessage, CLIAgentSessionSnapshot } from '@kalio/types';
import { lostTurnState } from './cli-agent-session-snapshot';

const call = (id: string): ChatMessage => ({ id: `m-${id}`, sessionId: 'child', role: 'assistant', content: '',
  toolCalls: [{ id, name: 'cli_agent', args: {} }], createdAt: 1 });
const result = (id: string): ChatMessage => ({ id: `r-${id}`, sessionId: 'child', role: 'tool_result', content: '{}', toolCallId: id, createdAt: 2 });
const saved = (status: CLIAgentSessionSnapshot['status']): CLIAgentSessionSnapshot => ({ childSessionId: 'child', parentSessionId: 'host',
  agentId: 'claude', workdir: '/tmp', status, lastPrompt: 'x', updatedAt: 1, lastExitCode: 0, lastOutput: 'FIRST RESULT' });

describe('W4: a CLI agent turn that lost its worker in a restart', () => {
  it('is failed, also when an earlier turn of the same agent was completed', () => {
    for (const lost of [lostTurnState([call('one')], null), lostTurnState([call('one'), result('one'), call('two')], saved('completed'))]) {
      expect(lost).toMatchObject({ status: 'failed', errorCode: 'CLI_AGENT_ERROR', failure: { retryable: false } });
      expect(lost?.lastOutput).toContain('its result is unknown');
      expect(lost).toHaveProperty('lastExitCode', undefined);
    }
  });
  it('is failed when only a "running" state was saved', () => {
    expect(lostTurnState([call('one'), result('one')], saved('running'))?.status).toBe('failed');
  });
  it('leaves finished and new agents alone', () => {
    expect(lostTurnState([call('one'), result('one')], saved('completed'))).toBeNull();
    expect(lostTurnState([], null)).toBeNull();
  });
});
