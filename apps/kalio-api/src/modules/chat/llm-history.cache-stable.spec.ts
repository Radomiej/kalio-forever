import { describe, expect, it } from 'vitest';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { compactLLMHistory, estimateMessageTokens, getSafeContextTarget } from './llm-history.utils';

/** T-75: compaction must not move the start of the prompt on every request, or the provider cache never hits. */
function pair(id: string, chars: number): ContextManagedLLMMessage[] {
  return [
    { role: 'assistant', content: '', toolCalls: [{ id, name: 'vfs_read', arguments: '{}' }] },
    { role: 'tool', toolCallId: id, content: 'x'.repeat(chars) },
  ] as ContextManagedLLMMessage[];
}

function history(activePairs: number): ContextManagedLLMMessage[] {
  const old = Array.from({ length: 30 }, (_, index) => pair(`old-${index}`, 4000)).flat();
  const active = Array.from({ length: activePairs }, (_, index) => pair(`new-${index}`, 4000)).flat();
  return [
    { role: 'system', content: 's'.repeat(4000) },
    { role: 'user', content: 'Build the model.' },
    ...old,
    { role: 'user', content: 'Judge feedback: fix the eyes.' },
    ...active,
  ] as ContextManagedLLMMessage[];
}

const firstKept = (messages: ContextManagedLLMMessage[]) => messages.find((message) => message.role === 'tool')?.toolCallId;

describe('compactLLMHistory prompt-cache stability (T-75)', () => {
  it('keeps the same prefix across consecutive requests while the active turn grows', () => {
    const window = 32_000;
    const results = Array.from({ length: 8 }, (_, index) => compactLLMHistory(history(index + 1), window, []));
    for (const result of results) {
      expect(result.reduce((sum, message) => sum + estimateMessageTokens(message), 0)).toBeLessThanOrEqual(getSafeContextTarget(window));
    }
    const starts = results.map(firstKept);
    // Growing by ~1K tokens a request, the cut may move at most once per 8K step: 8 requests, at most 2 distinct prefixes.
    expect(new Set(starts).size).toBeLessThanOrEqual(2);
    expect(starts.filter((start, index) => index > 0 && start !== starts[index - 1]).length).toBeLessThanOrEqual(1);
  });

  it('leaves a history under the target untouched', () => {
    const small = history(1).slice(0, 10);
    expect(compactLLMHistory(small, 32_000, [])).toBe(small);
  });
});
