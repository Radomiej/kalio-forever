import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LLMStreamChunk } from '@kalio/types';
import { AnthropicProvider } from './anthropic.provider';
import { createLLMProvider } from './provider-factory';
import type { StreamChatOptions } from '../llm.types';

function sse(events: Array<Record<string, unknown>>): Response {
  const text = events.map((e) => `event: ${String(e['type'])}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const stream = new ReadableStream({
    start(c) {
      // split mid-line to exercise buffering
      const bytes = new TextEncoder().encode(text);
      c.enqueue(bytes.slice(0, 40));
      c.enqueue(bytes.slice(40));
      c.close();
    },
  });
  return { ok: true, status: 200, statusText: 'OK', body: stream, text: async () => '' } as unknown as Response;
}

const start = (usage: Record<string, unknown> = { input_tokens: 10, output_tokens: 1 }) =>
  ({ type: 'message_start', message: { id: 'm', usage } });
const end = (stop: string, outputTokens = 7) => [
  { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: outputTokens } },
  { type: 'message_stop' },
];
const textBlock = (text: string, index = 0) => [
  { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index },
];

function opts(extra: Partial<StreamChatOptions> = {}): { options: StreamChatOptions; chunks: LLMStreamChunk[] } {
  const chunks: LLMStreamChunk[] = [];
  return { chunks, options: { sessionId: 's', messageId: 'm', onChunk: (c) => chunks.push(c), ...extra } };
}

function mockFetch(response: Response | Response[]) {
  const queue = Array.isArray(response) ? [...response] : [response];
  const fn = vi.fn().mockImplementation(async () => queue.length > 1 ? queue.shift()! : queue[0]!);
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('AnthropicProvider', () => {
  it('factory returns the native provider and posts to /messages with x-api-key + version', async () => {
    const provider = createLLMProvider({ provider: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-haiku-5-5' });
    expect(provider).toBeInstanceOf(AnthropicProvider);
    const fetchMock = mockFetch(sse([start(), ...textBlock('hi'), ...end('end_turn')]));
    const { options } = opts({ maxOutputTokens: 32 });
    await provider.streamChat([{ role: 'system', content: 'sys' }, { role: 'user', content: 'hello' }], [], options);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'sk-ant-test', 'anthropic-version': '2023-06-01' });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 32, stream: true });
    // T-65: explicit breakpoint after the static prefix (tools + system) and automatic caching for the growing tail.
    expect(body['system']).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
    expect(body['cache_control']).toEqual({ type: 'ephemeral' });
    expect(body['messages']).toEqual([{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]);
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('thinking');
  });

  it('asks always-thinking models for summarized thinking so long thinking streams visible progress (T-86)', async () => {
    // Fable/Opus 5.x/Sonnet 5.x think by default with display "omitted": thinking deltas are empty, so a sub-agent
    // idle budget saw no progress for minutes and killed the Fable modeler (SUBAGENT_TIMEOUT).
    for (const model of ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5']) {
      const fetchMock = mockFetch(sse([start(), ...textBlock('hi'), ...end('end_turn')]));
      await new AnthropicProvider('k', model).streamChat([{ role: 'user', content: 'hello' }], [], opts().options);
      const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>;
      expect(body['thinking'], model).toEqual({ type: 'adaptive', display: 'summarized' });
    }
    for (const model of ['claude-haiku-4-5', 'claude-opus-4-8', 'claude-sonnet-4-6']) {
      const fetchMock = mockFetch(sse([start(), ...textBlock('hi'), ...end('end_turn')]));
      await new AnthropicProvider('k', model).streamChat([{ role: 'user', content: 'hello' }], [], opts().options);
      const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>;
      expect(body, model).not.toHaveProperty('thinking');
    }
  });

  it('gives always-thinking models a 128k output default so thinking cannot eat the whole budget (T-86)', async () => {
    // Live Fable 5.2 modeler: 32000 output tokens spent on thinking, no tool call, stop_reason max_tokens.
    const maxTokens = async (model: string, maxOutputTokens?: number) => {
      const fetchMock = mockFetch(sse([start(), ...textBlock('hi'), ...end('end_turn')]));
      await new AnthropicProvider('k', model).streamChat([{ role: 'user', content: 'hello' }], [], { ...opts().options, maxOutputTokens });
      return (JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>)['max_tokens'];
    };
    for (const model of ['claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5']) {
      expect(await maxTokens(model), model).toBe(128_000);
    }
    for (const model of ['claude-haiku-4-5', 'claude-haiku-5-5', 'claude-opus-4-8', 'claude-sonnet-4-6']) {
      expect(await maxTokens(model), model).toBe(32_000);
    }
    expect(await maxTokens('claude-fable-5-2', 4096)).toBe(4096);
  });

  it('streams text, thinking and usage, and emits a final done chunk', async () => {
    mockFetch(sse([
      start({ input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 }),
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
      { type: 'content_block_stop', index: 0 },
      ...textBlock('Hello', 1),
      { type: 'ping' },
      ...end('end_turn', 9),
    ]));
    const { options, chunks } = opts();
    const calls = await new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], options);
    expect(calls).toEqual([]);
    expect(chunks.filter((c) => c.thinking).map((c) => c.delta)).toEqual(['hmm']);
    expect(chunks.filter((c) => !c.thinking && c.delta).map((c) => c.delta)).toEqual(['Hello']);
    expect(chunks.find((c) => c.usage)?.usage).toEqual({ promptTokens: 15, completionTokens: 9, totalTokens: 24, cachedPromptTokens: 5 });
    expect(chunks[chunks.length - 1]).toMatchObject({ done: true });
  });

  it('assembles streamed tool_use input_json_delta into Kalio tool calls and sends tool defs', async () => {
    const fetchMock = mockFetch(sse([
      start(),
      ...textBlock('calling'),
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'lookup', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"q":"a' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'b"}' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_2', name: 'noargs', input: {} } },
      { type: 'content_block_stop', index: 2 },
      ...end('tool_use'),
    ]));
    const argChunks: Array<[string, number]> = [];
    const { options } = opts({ onToolArgChunk: (n, d) => argChunks.push([n, d]) });
    const calls = await new AnthropicProvider('k', 'm').streamChat(
      [{ role: 'user', content: 'x' }],
      [{ name: 'lookup', description: 'd', parameters: { type: 'object', properties: { q: { type: 'string' } } } }],
      options,
    );
    expect(calls).toEqual([
      { id: 'toolu_1', name: 'lookup', args: { q: 'ab' } },
      { id: 'toolu_2', name: 'noargs', args: {} },
    ]);
    expect(argChunks.some(([n, d]) => n === 'lookup' && d > 0)).toBe(true);
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>;
    expect(body['tools']).toEqual([{ name: 'lookup', description: 'd', input_schema: { type: 'object', properties: { q: { type: 'string' } } } }]);
  });

  it('throws LLM_BAD_TOOL_ARGS for malformed streamed tool JSON', async () => {
    mockFetch(sse([
      start(),
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'x', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
      { type: 'content_block_stop', index: 0 },
      ...end('tool_use'),
    ]));
    await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts().options))
      .rejects.toMatchObject({ code: 'LLM_BAD_TOOL_ARGS' });
  });

  it('maps stream error events to provider error codes', async () => {
    mockFetch(sse([start(), { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]));
    await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts().options))
      .rejects.toMatchObject({ code: 'LLM_PROVIDER_DOWN' });
  });

  it('maps HTTP 401 to LLM_AUTH without retrying and 400 to LLM_ERROR', async () => {
    const fail = (status: number, body: string) =>
      ({ ok: false, status, statusText: 'x', body: null, text: async () => body }) as unknown as Response;
    const fetchMock = mockFetch(fail(401, '{"error":{"type":"authentication_error","message":"bad"}}'));
    await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts().options))
      .rejects.toMatchObject({ code: 'LLM_AUTH' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    mockFetch(fail(400, '{"error":{"type":"invalid_request_error","message":"nope"}}'));
    await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts().options))
      .rejects.toMatchObject({ code: 'LLM_ERROR' });
  });

  it('returns [] without fetching when already aborted', async () => {
    const fetchMock = mockFetch(sse([]));
    const controller = new AbortController();
    controller.abort();
    const calls = await new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts({ abortSignal: controller.signal }).options);
    expect(calls).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('structured output', () => {
    const request = {
      name: 'r',
      schema: { type: 'object', properties: { n: { type: 'number', minimum: 0, maximum: 1 } }, required: ['n'] },
    };

    it('sends a sanitized output_config.format and delivers output validated against the original schema', async () => {
      const fetchMock = mockFetch(sse([start(), ...textBlock('{"n":'), ...textBlock('0.5', 1), ...textBlock('}', 2), ...end('end_turn')]));
      const received: unknown[] = [];
      const { options, chunks } = opts({ structuredOutput: request, onStructuredOutput: (v) => received.push(v) });
      await new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], options);
      expect(received).toEqual([{ n: 0.5 }]);
      expect(chunks.filter((c) => c.delta && !c.thinking)).toEqual([]);
      const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as { output_config: { format: { type: string; schema: Record<string, unknown> } } };
      expect(body.output_config.format.type).toBe('json_schema');
      const sent = JSON.stringify(body.output_config.format.schema);
      expect(sent).not.toContain('"minimum"');
      expect(sent).toContain('"additionalProperties":false');
    });

    it('treats stop_reason max_tokens as invalid structured output even when the JSON happens to parse', async () => {
      mockFetch(sse([start(), ...textBlock('{"n":0.5}'), ...end('max_tokens')]));
      const onOut = vi.fn();
      await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts({ structuredOutput: request, onStructuredOutput: onOut }).options))
        .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT', message: expect.stringContaining('max_tokens') });
      expect(onOut).not.toHaveBeenCalled();
    });

    it('treats stop_reason stop_sequence as invalid structured output even when the JSON is schema-valid', async () => {
      mockFetch(sse([start(), ...textBlock('{"n":0.5}'), ...end('stop_sequence')]));
      const onOut = vi.fn();
      await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts({ structuredOutput: request, onStructuredOutput: onOut }).options))
        .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT', message: expect.stringContaining('stop_sequence') });
      expect(onOut).not.toHaveBeenCalled();
    });

    it('rejects values that violate constraints dropped from the sanitized schema', async () => {
      mockFetch(sse([start(), ...textBlock('{"n":5}'), ...end('end_turn')]));
      await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts({ structuredOutput: request }).options))
        .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
    });

    it('rejects an empty structured response and a refusal', async () => {
      mockFetch(sse([start(), ...end('end_turn')]));
      await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts({ structuredOutput: request }).options))
        .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
      mockFetch(sse([start(), ...end('refusal')]));
      await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], opts({ structuredOutput: request }).options))
        .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
    });
  });
});
