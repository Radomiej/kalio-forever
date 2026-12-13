import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ChatMessage, ResponseAttribution } from '@kalio/types';
import { ResponseModelBadge, ResponseModelBadges } from './ResponseModelBadge';
import { collectResponseAttributions, formatResponseAttribution, latestResponseAttribution } from './responseAttribution';

const anthropic: ResponseAttribution = { runtimeKind: 'direct-llm', provider: 'anthropic', model: 'claude-haiku-5-5' };
const openai: ResponseAttribution = { runtimeKind: 'direct-llm', provider: 'openai', model: 'gpt-6-luna' };
const claudeCode: ResponseAttribution = { runtimeKind: 'claude-agent-sdk', model: 'claude-sonnet-5-5' };
const msg = (id: string, role: ChatMessage['role'], attribution?: ResponseAttribution): ChatMessage =>
  ({ id, sessionId: 's', role, content: id, createdAt: 1, ...(attribution ? { attribution } : {}) });

describe('ResponseModelBadge', () => {
  it('renders "provider · model" with data attributes for a direct LLM', () => {
    render(<ResponseModelBadge attribution={anthropic} />);
    const badge = screen.getByTestId('response-model-badge');
    expect(badge).toHaveTextContent('Anthropic · claude-haiku-5-5');
    expect(badge).toHaveAttribute('data-provider', 'anthropic');
    expect(badge).toHaveAttribute('data-model', 'claude-haiku-5-5');
  });

  it('labels CLI runtimes by runtime instead of provider', () => {
    render(<ResponseModelBadge attribution={claudeCode} />);
    const badge = screen.getByTestId('response-model-badge');
    expect(badge).toHaveTextContent('Claude Code CLI · claude-sonnet-5-5');
    expect(badge).toHaveAttribute('data-provider', 'claude-agent-sdk');
  });

  it('renders nothing for legacy messages without attribution or without usable fields', () => {
    const { container, rerender } = render(<ResponseModelBadge attribution={undefined} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ResponseModelBadge attribution={{ runtimeKind: 'direct-llm' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('formats unknown providers verbatim and omits a missing model', () => {
    expect(formatResponseAttribution({ runtimeKind: 'direct-llm', provider: 'acme' })).toBe('acme');
    expect(formatResponseAttribution({ runtimeKind: 'codex-app-server' })).toBe('Codex CLI');
  });

  it('collects distinct attributions of assistant messages ordered by latest use and finds the latest', () => {
    const messages = [msg('a', 'assistant', anthropic), msg('u', 'user'), msg('b', 'assistant', openai), msg('c', 'assistant', anthropic), msg('legacy', 'assistant')];
    expect(collectResponseAttributions(messages)).toEqual([openai, anthropic]);
    expect(latestResponseAttribution(messages)).toEqual(anthropic);
    expect(latestResponseAttribution([msg('legacy', 'assistant')])).toBeUndefined();
    render(<ResponseModelBadges attributions={collectResponseAttributions(messages)} />);
    expect(screen.getAllByTestId('response-model-badge')).toHaveLength(2);
  });
});
