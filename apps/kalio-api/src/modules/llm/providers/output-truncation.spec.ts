import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from './anthropic.provider';
import { BaseOpenAICompatibleProvider } from './base-openai-compatible.provider';
import { OpenAIProvider } from './openai.provider';
import type { StreamChatOptions } from '../llm.types';

// T-20261217-40: providers must report output-length truncation and drop the cut-off tool call
// instead of hiding it (docs/spec/llm-output-truncation.md).

function stubSse(events: Array<Record<string, unknown> | string>): void {
  const text = events
    .map((e) => (typeof e === 'string' ? `data: ${e}\n\n` : `data: ${JSON.stringify(e)}\n\n`))
    .join('');
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(text));
      c.close();
    },
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK', body: stream, text: async () => '' }));
}

function options(): { options: StreamChatOptions; truncated: Array<{ providerReason: string }> } {
  const truncated: Array<{ providerReason: string }> = [];
  return {
    truncated,
    options: {
      sessionId: 's',
      messageId: 'm',
      onChunk: () => undefined,
      onOutputTruncated: (info: { providerReason: string }) => truncated.push(info),
    },
  };
}

const tool = [{ name: 'write_file', description: 'w', parameters: { type: 'object' } }];
const anthropicStart = { type: 'message_start', message: { id: 'm', usage: { input_tokens: 5, output_tokens: 1 } } };
const anthropicEnd = (stop: string) => [
  { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 32000 } },
  { type: 'message_stop' },
];

afterEach(() => vi.unstubAllGlobals());

describe('AnthropicProvider output truncation', () => {
  it('reports max_tokens and drops a tool_use block that never stopped', async () => {
    stubSse([
      anthropicStart,
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'write_file', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a.py","content":"import bpy\\n' } },
      ...anthropicEnd('max_tokens'),
    ]);
    const { options: opts, truncated } = options();
    const calls = await new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], tool, opts);
    expect(calls).toEqual([]);
    expect(truncated).toEqual([{ providerReason: 'max_tokens' }]);
  });

  it('drops a stopped but unparseable tool_use block on max_tokens and keeps complete calls', async () => {
    stubSse([
      anthropicStart,
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'write_file', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a.py"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't2', name: 'write_file', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"b.py","con' } },
      { type: 'content_block_stop', index: 1 },
      ...anthropicEnd('max_tokens'),
    ]);
    const { options: opts, truncated } = options();
    const calls = await new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], tool, opts);
    expect(calls).toEqual([{ id: 't1', name: 'write_file', args: { path: 'a.py' } }]);
    expect(truncated).toEqual([{ providerReason: 'max_tokens' }]);
  });

  it('does not report truncation for end_turn and still rejects malformed args without truncation', async () => {
    stubSse([
      anthropicStart,
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'write_file', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
      { type: 'content_block_stop', index: 0 },
      ...anthropicEnd('tool_use'),
    ]);
    const { options: opts, truncated } = options();
    await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], tool, opts))
      .rejects.toMatchObject({ code: 'LLM_BAD_TOOL_ARGS' });
    expect(truncated).toEqual([]);
  });
});

describe('OpenAI-compatible chat completions output truncation', () => {
  it('reports finish_reason length and drops the partial tool call', async () => {
    stubSse([
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write_file', arguments: '{"path":"a.py","content":"imp' } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] },
      '[DONE]',
    ]);
    const { options: opts, truncated } = options();
    const provider = new BaseOpenAICompatibleProvider('TestProvider', 'k', 'gpt-4', 'https://api.test.com');
    const calls = await provider.streamChat([{ role: 'user', content: 'x' }], tool, opts);
    expect(calls).toEqual([]);
    expect(truncated).toEqual([{ providerReason: 'length' }]);
  });

  it('does not report truncation for finish_reason stop', async () => {
    stubSse([
      { choices: [{ index: 0, delta: { content: 'done' } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      '[DONE]',
    ]);
    const { options: opts, truncated } = options();
    const provider = new BaseOpenAICompatibleProvider('TestProvider', 'k', 'gpt-4', 'https://api.test.com');
    await provider.streamChat([{ role: 'user', content: 'x' }], [], opts);
    expect(truncated).toEqual([]);
  });
});

describe('OpenAI /v1/responses output truncation', () => {
  it('reports incomplete max_output_tokens and drops the partial function call', async () => {
    stubSse([
      { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'write_file', arguments: '' } },
      { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"path":"a.py","content":"imp' },
      { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 1, output_tokens: 2 } } },
    ]);
    const { options: opts, truncated } = options();
    const calls = await new OpenAIProvider('k', 'gpt-6.2-sol').streamChat([{ role: 'user', content: 'x' }], tool, opts);
    expect(calls).toEqual([]);
    expect(truncated).toEqual([{ providerReason: 'max_output_tokens' }]);
  });
});
