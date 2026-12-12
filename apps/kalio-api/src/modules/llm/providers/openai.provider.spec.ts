import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAIProvider } from './openai.provider';

async function requestBody(provider: OpenAIProvider): Promise<Record<string, unknown>> {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: stream });
  vi.stubGlobal('fetch', fetchMock);
  await provider.streamChat([{ role: 'user', content: 'hi' }], [], {
    sessionId: 's', messageId: 'm', maxOutputTokens: 64, onChunk: vi.fn(),
  });
  return JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as Record<string, unknown>;
}

describe('OpenAIProvider output cap', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('REGRESSION: sends max_completion_tokens to api.openai.com (max_tokens is rejected with HTTP 400)', async () => {
    const body = await requestBody(new OpenAIProvider('sk-test', 'gpt-5.4-mini'));
    expect(body['max_completion_tokens']).toBe(64);
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('keeps max_tokens for OpenAI-compatible proxies behind a custom baseUrl', async () => {
    const body = await requestBody(new OpenAIProvider('sk-test', 'm', 'https://proxy.example.com/v1'));
    expect(body['max_tokens']).toBe(64);
  });
});
