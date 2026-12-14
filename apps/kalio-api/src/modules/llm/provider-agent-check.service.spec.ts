import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderAgentCheckService } from './provider-agent-check.service';
import type { LLMService } from './llm.service';
import type { TimeoutSettingsService } from '../credentials/timeout-settings.service';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('ProviderAgentCheckService', () => {
  const streamChatWithConfig = vi.fn();
  const timeouts = { getProviderTimeoutMs: vi.fn().mockResolvedValue(5000) };
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let service: ProviderAgentCheckService;
  const toolCall = [{ id: 't1', name: 'kalio_check_tool', args: { text: 'ok' } }];

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    service = new ProviderAgentCheckService(
      { streamChatWithConfig } as unknown as LLMService,
      timeouts as unknown as TimeoutSettingsService,
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('passes the full checklist and sends one tiny chat request with a dummy tool through the runtime path', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'gpt-6-luna' }, { id: 'other' }] }));
    streamChatWithConfig.mockResolvedValue(toolCall);

    const result = await service.run({ provider: 'openai', apiKey: 'sk-secret', model: 'gpt-6-luna' });

    expect(result).toMatchObject({
      ok: true,
      modelCount: 2,
      checks: { keyValid: { ok: true }, modelAvailable: { ok: true }, chat: { ok: true }, toolCalling: { ok: true } },
    });
    expect(streamChatWithConfig).toHaveBeenCalledTimes(1);
    const [config, , tools, options] = streamChatWithConfig.mock.calls[0] as [Record<string, string>, unknown, Array<{ name: string }>, { maxOutputTokens: number }];
    expect(config).toMatchObject({ provider: 'openai', model: 'gpt-6-luna' });
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('kalio_check_tool');
    expect(options.maxOutputTokens).toBeLessThanOrEqual(1024);
    expect(JSON.stringify(result)).not.toContain('sk-secret');
  });

  it('reports an invalid key with the provider error text and skips chat and tool calling', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: 'Incorrect API key provided' } }, 401));

    const result = await service.run({ provider: 'openai', apiKey: 'bad', model: 'gpt-6-luna' });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('Incorrect API key provided');
    expect(result.checks.keyValid).toEqual({ ok: false, error: 'Incorrect API key provided' });
    expect(result.checks.chat).toEqual({ ok: false, skipped: true });
    expect(result.checks.toolCalling).toEqual({ ok: false, skipped: true });
    expect(streamChatWithConfig).not.toHaveBeenCalled();
  });

  it('flags a model that is not listed but still runs the chat so the provider error is surfaced', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'other' }] }));
    streamChatWithConfig.mockRejectedValue(new Error('The model `nope` does not exist'));

    const result = await service.run({ provider: 'openai', apiKey: 'k', model: 'nope' });

    expect(result.checks.modelAvailable.ok).toBe(false);
    expect(result.checks.modelAvailable.error).toContain('"nope"');
    expect(result.checks.chat).toEqual({ ok: false, error: 'The model `nope` does not exist' });
    expect(result.checks.toolCalling).toEqual({ ok: false, skipped: true });
    expect(result.ok).toBe(false);
  });

  it('marks tool calling failed when the request succeeds but the model never calls the tool', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'm' }] }));
    streamChatWithConfig.mockResolvedValue([]);

    const result = await service.run({ provider: 'anthropic', apiKey: 'k', model: 'm' });

    expect(result.checks.chat).toEqual({ ok: true });
    expect(result.checks.toolCalling.ok).toBe(false);
    expect(result.checks.toolCalling.error).toContain('did not call');
    expect(result.ok).toBe(false);
  });

  it('treats an unsupported /models route as skipped and lets the chat step decide', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 404 }));
    streamChatWithConfig.mockResolvedValue(toolCall);

    const result = await service.run({ provider: 'custom', apiKey: 'k', model: 'm', baseUrl: 'https://gw.example/v1' });

    expect(result.checks.keyValid).toEqual({ ok: true, skipped: true });
    expect(result.checks.modelAvailable).toEqual({ ok: false, skipped: true });
    expect(result.ok).toBe(true);
  });

  it('requires a baseUrl for custom providers and never hits the network', async () => {
    const result = await service.run({ provider: 'custom', apiKey: 'k', model: 'm' });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('baseUrl is required for custom or unrecognized providers');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips the models call for the mock provider', async () => {
    streamChatWithConfig.mockResolvedValue(toolCall);
    const result = await service.run({ provider: 'mock', apiKey: '', model: 'mock' });
    expect(result.ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a network failure on the models call as an invalid key step with the error text', async () => {
    fetchMock.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
    const result = await service.run({ provider: 'openai', apiKey: 'k', model: 'm' });
    expect(result.checks.keyValid).toEqual({ ok: false, error: 'getaddrinfo ENOTFOUND' });
  });

  it('requires an API key for non-local providers', async () => {
    const result = await service.run({ provider: 'openai', apiKey: '', model: 'm' });
    expect(result.checks.keyValid).toEqual({ ok: false, error: 'API key not available' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
