import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LLMStreamChunk } from '@kalio/types';
import { BaseOpenAICompatibleProvider } from './base-openai-compatible.provider';

// T-65: chat/completions providers (OpenAI, OpenRouter, CometAPI) report cache hits in prompt_tokens_details.cached_tokens.
function stubSse(events: Array<Record<string, unknown> | string>): void {
  const text = events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK', body, text: async () => '' }));
}

async function usageOf(usage: Record<string, unknown>): Promise<LLMStreamChunk['usage']> {
  stubSse([
    { choices: [{ index: 0, delta: { content: 'hi' } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage },
    '[DONE]',
  ]);
  const chunks: LLMStreamChunk[] = [];
  await new BaseOpenAICompatibleProvider('TestProvider', 'k', 'gpt-4', 'https://api.test.com')
    .streamChat([{ role: 'user', content: 'x' }], [], { sessionId: 's', messageId: 'm', onChunk: (c) => chunks.push(c) });
  return chunks.find((c) => c.usage)?.usage;
}

afterEach(() => vi.unstubAllGlobals());

describe('chat/completions usage', () => {
  it('reports cached prompt tokens from prompt_tokens_details', async () => {
    expect(await usageOf({ prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_tokens_details: { cached_tokens: 64 } }))
      .toEqual({ promptTokens: 100, completionTokens: 5, totalTokens: 105, cachedPromptTokens: 64 });
  });

  it('omits cachedPromptTokens when nothing was cached', async () => {
    expect(await usageOf({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 } }))
      .toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 });
  });
});
