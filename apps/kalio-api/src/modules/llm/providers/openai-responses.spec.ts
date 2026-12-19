import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LLMStreamChunk } from '@kalio/types';
import { LLMProviderError } from './base-openai-compatible.provider';
import { buildResponsesInput, buildResponsesRequestBody, parseResponsesUsage, usesOpenAIResponsesApi } from './openai-responses.mapping';
import { OpenAIProvider } from './openai.provider';

function sse(...events: Array<Record<string, unknown>>): string {
  return events.map((e) => `event: ${String(e['type'])}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

function stubFetch(payload: string, status = 200): ReturnType<typeof vi.fn> {
  const chunks = [payload.slice(0, 40), payload.slice(40)]; // split mid-line to exercise buffering
  const stream = new ReadableStream({
    start(c) {
      for (const part of chunks) c.enqueue(new TextEncoder().encode(part));
      c.close();
    },
  });
  const fn = vi.fn().mockResolvedValue(status === 200
    ? { ok: true, status, body: stream }
    : { ok: false, status, statusText: 'Bad Request', body: stream, text: async () => payload });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const base = { sessionId: 's', messageId: 'm' };
const completed = { type: 'response.completed', response: { usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } } };

describe('usesOpenAIResponsesApi', () => {
  it('routes gpt-6.x on api.openai.com to responses', () => {
    expect(usesOpenAIResponsesApi('https://api.openai.com/v1', 'gpt-6.2-sol')).toBe(true);
    expect(usesOpenAIResponsesApi('https://api.openai.com/v1', 'gpt-6-luna')).toBe(true);
  });
  it('keeps chat/completions for older models and custom base URLs', () => {
    expect(usesOpenAIResponsesApi('https://api.openai.com/v1', 'gpt-5.4-mini')).toBe(false);
    expect(usesOpenAIResponsesApi('https://proxy.example.com/v1', 'gpt-6-luna')).toBe(false);
    expect(usesOpenAIResponsesApi('not a url', 'gpt-6-luna')).toBe(false);
  });
});

describe('parseResponsesUsage', () => {
  it('reports cached input tokens inside promptTokens and as cachedPromptTokens', () => {
    expect(parseResponsesUsage({ input_tokens: 100, input_tokens_details: { cached_tokens: 80 }, output_tokens: 5, total_tokens: 105 }))
      .toEqual({ promptTokens: 100, completionTokens: 5, totalTokens: 105, cachedPromptTokens: 80 });
  });

  it('omits cachedPromptTokens when the provider reports none', () => {
    expect(parseResponsesUsage({ input_tokens: 7, output_tokens: 3, total_tokens: 10 }))
      .toEqual({ promptTokens: 7, completionTokens: 3, totalTokens: 10 });
  });
});

describe('buildResponsesInput', () => {
  it('maps system/user/assistant tool calls and tool results', () => {
    const input = buildResponsesInput([
      { role: 'system', content: 'sys' },
      { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'get_weather', args: { city: 'X' } }] },
      { role: 'tool', content: 'sunny', toolCallId: 'call_1', name: 'get_weather' },
      { role: 'assistant', content: 'done' },
    ]);
    expect(input).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: [{ type: 'input_text', text: 'look' }, { type: 'input_image', image_url: 'data:image/png;base64,AA' }] },
      { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"X"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'sunny' },
      { role: 'assistant', content: 'done' },
    ]);
  });

  it('builds tools, max_output_tokens and text.format', () => {
    const body = JSON.parse(buildResponsesRequestBody(
      'gpt-6-luna',
      [{ role: 'user', content: 'hi' }],
      [{ name: 't', description: 'd', parameters: { type: 'object' } }],
      { maxOutputTokens: 50, structuredOutput: { name: 'out', schema: { type: 'object' }, strict: true } },
    )) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'gpt-6-luna', stream: true, store: false, max_output_tokens: 50,
      tools: [{ type: 'function', name: 't', description: 'd', parameters: { type: 'object' }, strict: false }],
      text: { format: { type: 'json_schema', name: 'out', schema: { type: 'object' }, strict: true } },
    });
  });
});

describe('OpenAIProvider on the Responses API', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts to /responses for gpt-6 and /chat/completions for gpt-5.4 and custom base URLs', async () => {
    const f1 = stubFetch(sse(completed));
    await new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'hi' }], [], { ...base, onChunk: vi.fn() });
    expect(f1.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/responses');

    const f2 = stubFetch('data: [DONE]\n\n');
    await new OpenAIProvider('k', 'gpt-5.4-mini').streamChat([{ role: 'user', content: 'hi' }], [], { ...base, onChunk: vi.fn() });
    expect(f2.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/chat/completions');

    const f3 = stubFetch('data: [DONE]\n\n');
    await new OpenAIProvider('k', 'gpt-6-luna', 'https://proxy.example.com/v1').streamChat([{ role: 'user', content: 'hi' }], [], { ...base, onChunk: vi.fn() });
    expect(f3.mock.calls[0]?.[0]).toBe('https://proxy.example.com/v1/chat/completions');
  });

  it('streams text, usage and tool calls (call_id preserved, args assembled from deltas)', async () => {
    stubFetch(sse(
      { type: 'response.created', response: {} },
      { type: 'response.output_item.added', output_index: 0, item: { type: 'message' } },
      { type: 'response.output_text.delta', delta: 'Hel' },
      { type: 'response.output_text.delta', delta: 'lo' },
      { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc_1', call_id: 'call_abc', name: 'get_weather', arguments: '' } },
      { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '{"city":' },
      { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '"Paris"}' },
      { type: 'response.function_call_arguments.done', output_index: 1, item_id: 'fc_1', arguments: '{"city":"Paris"}' },
      { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', call_id: 'call_abc', name: 'get_weather', arguments: '{"city":"Paris"}' } },
      completed,
    ));
    const chunks: LLMStreamChunk[] = [];
    const argChunks: Array<[string, number]> = [];
    const calls = await new OpenAIProvider('k', 'gpt-6.2-sol').streamChat(
      [{ role: 'user', content: 'weather?' }],
      [{ name: 'get_weather', description: 'w', parameters: { type: 'object' } }],
      { ...base, onChunk: (c) => chunks.push(c), onToolArgChunk: (n, d) => argChunks.push([n, d]) },
    );
    expect(calls).toEqual([{ id: 'call_abc', name: 'get_weather', args: { city: 'Paris' } }]);
    expect(chunks.filter((c) => c.delta).map((c) => c.delta).join('')).toBe('Hello');
    expect(chunks.find((c) => c.usage)?.usage).toEqual({ promptTokens: 7, completionTokens: 3, totalTokens: 10 });
    expect(chunks.at(-1)).toMatchObject({ done: true });
    expect(argChunks.some(([n, d]) => n === 'get_weather' && d > 0)).toBe(true);
  });

  it('emits reasoning summary deltas as thinking chunks', async () => {
    stubFetch(sse({ type: 'response.reasoning_summary_text.delta', delta: 'hmm' }, completed));
    const chunks: LLMStreamChunk[] = [];
    await new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], { ...base, onChunk: (c) => chunks.push(c) });
    expect(chunks[0]).toMatchObject({ delta: 'hmm', thinking: true });
  });

  it('collects structured output instead of streaming it as text', async () => {
    stubFetch(sse({ type: 'response.output_text.delta', delta: '{"a":' }, { type: 'response.output_text.delta', delta: '1}' }, completed));
    const onStructuredOutput = vi.fn();
    const chunks: LLMStreamChunk[] = [];
    await new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], {
      ...base, onChunk: (c) => chunks.push(c), onStructuredOutput,
      structuredOutput: { name: 'o', schema: { type: 'object', properties: { a: { type: 'number' } } } },
    });
    expect(onStructuredOutput).toHaveBeenCalledWith({ a: 1 });
    expect(chunks.some((c) => c.delta === '{"a":')).toBe(false);
  });

  it('maps HTTP errors to LLMProviderError codes', async () => {
    stubFetch(JSON.stringify({ error: { message: 'bad key' } }), 401);
    await expect(new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], { ...base, onChunk: vi.fn() }))
      .rejects.toMatchObject({ code: 'LLM_AUTH' });
  });

  it('propagates in-stream error and response.failed events', async () => {
    stubFetch(sse({ type: 'error', code: 'insufficient_quota', message: 'no credit' }));
    await expect(new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], { ...base, onChunk: vi.fn() }))
      .rejects.toMatchObject({ code: 'LLM_QUOTA' });

    stubFetch(sse({ type: 'response.failed', response: { error: { code: 'server_error', message: 'boom' } } }));
    await expect(new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], { ...base, onChunk: vi.fn() }))
      .rejects.toBeInstanceOf(LLMProviderError);
  });

  it('fails when the stream ends without a terminal event and on malformed tool args', async () => {
    stubFetch(sse({ type: 'response.output_text.delta', delta: 'x' }));
    await expect(new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], { ...base, onChunk: vi.fn() }))
      .rejects.toMatchObject({ code: 'LLM_PROVIDER_DOWN' });

    stubFetch(sse(
      { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'c', name: 't' } },
      { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{bad' },
      completed,
    ));
    await expect(new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], { ...base, onChunk: vi.fn() }))
      .rejects.toMatchObject({ code: 'LLM_BAD_TOOL_ARGS' });
  });

  it('returns immediately without fetching when already aborted', async () => {
    const fn = stubFetch(sse(completed));
    const ac = new AbortController();
    ac.abort();
    const calls = await new OpenAIProvider('k', 'gpt-6-luna').streamChat([{ role: 'user', content: 'x' }], [], { ...base, onChunk: vi.fn(), abortSignal: ac.signal });
    expect(calls).toEqual([]);
    expect(fn).not.toHaveBeenCalled();
  });
});
