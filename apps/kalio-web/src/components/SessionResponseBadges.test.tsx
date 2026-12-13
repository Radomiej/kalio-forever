import { Profiler } from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, ResponseAttribution } from '@kalio/types';
import { useSessionStore } from '../store/sessionStore';
import { SessionResponseBadges } from './SessionResponseBadges';

const openai: ResponseAttribution = { runtimeKind: 'direct-llm', provider: 'openai', model: 'gpt-x' };
const anthropic: ResponseAttribution = { runtimeKind: 'direct-llm', provider: 'anthropic', model: 'claude-y' };
const assistant = (id: string, turnId: string, attribution?: ResponseAttribution): ChatMessage =>
  ({ id, sessionId: 'S', role: 'assistant', content: id, turnId, createdAt: 1, ...(attribution ? { attribution } : {}) });

function seed(messages: ChatMessage[]) {
  useSessionStore.setState({ activeSessionId: 'S', sessionMessages: { S: messages }, messages } as never);
}

describe('SessionResponseBadges', () => {
  beforeEach(() => seed([]));

  it('renders the attributions of the requested turn only', () => {
    seed([assistant('a1', 't1', openai), assistant('a2', 't2', anthropic)]);
    render(<SessionResponseBadges sessionId="S" turnId="t1" />);
    expect(screen.getAllByTestId('response-model-badge')).toHaveLength(1);
    expect(screen.getByTestId('response-model-badge')).toHaveAttribute('data-model', 'gpt-x');
  });

  it('latestOnly renders the model of the most recent attributed reply', () => {
    seed([assistant('a1', 't1', openai), assistant('a2', 't1', anthropic)]);
    render(<SessionResponseBadges sessionId="S" latestOnly />);
    expect(screen.getByTestId('response-model-badge')).toHaveAttribute('data-model', 'claude-y');
  });

  it('does not re-render badges of other turns when unrelated messages stream (REGRESSION)', () => {
    seed([assistant('a1', 't1', openai)]);
    let commits = 0;
    render(
      <Profiler id="badge" onRender={() => { commits++; }}>
        <SessionResponseBadges sessionId="S" turnId="t1" />
      </Profiler>,
    );
    commits = 0;
    for (let i = 0; i < 5; i++) {
      act(() => { seed([assistant('a1', 't1', openai), assistant('live', 't2', anthropic), assistant(`x${i}`, 't2')]); });
    }
    expect(commits).toBe(0);
  });

  it('updates when its own turn gains an attribution', () => {
    seed([assistant('a1', 't1')]);
    render(<SessionResponseBadges sessionId="S" turnId="t1" />);
    expect(screen.queryByTestId('response-model-badge')).not.toBeInTheDocument();
    act(() => { seed([assistant('a1', 't1', openai)]); });
    expect(screen.getByTestId('response-model-badge')).toBeInTheDocument();
  });
});
