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
    const body = await requestBody(new OpenAIProvider('sk-test', 'gpt-6-luna'));
    expect(body['max_completion_tokens']).toBe(64);
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('keeps max_tokens for OpenAI-compatible proxies behind a custom baseUrl', async () => {
    const body = await requestBody(new OpenAIProvider('sk-test', 'm', 'https://proxy.example.com/v1'));
    expect(body['max_tokens']).toBe(64);
  });
});

describe('Anthropic (Claude API key) provider', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('creates a provider that calls the Anthropic OpenAI-compatible endpoint with the key in Bearer and x-api-key', async () => {
    const { createLLMProvider } = await import('./provider-factory');
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); c.close(); } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: stream });
    vi.stubGlobal('fetch', fetchMock);

    await createLLMProvider({ provider: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-sonnet-5-5' })
      .streamChat([{ role: 'user', content: 'hi' }], [], { sessionId: 's', messageId: 'm', maxOutputTokens: 32, onChunk: vi.fn() });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/chat/completions');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-ant-test', 'x-api-key': 'sk-ant-test', 'anthropic-version': '2023-06-01' });
    expect(JSON.parse(String(init.body))['max_tokens']).toBe(32);
  });
});
