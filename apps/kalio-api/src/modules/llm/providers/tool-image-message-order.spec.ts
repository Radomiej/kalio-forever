import { describe, expect, it, vi } from 'vitest';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';
import { buildAnthropicMessages } from './anthropic-message-mapper';
import { buildResponsesInput } from './openai-responses.mapping';
import { OpenAICompatibleProvider } from './openai-compatible.provider';
import { getLastUserMessageText } from './mock.provider.helpers';

// T-11b: the synthetic tool-image message sits after all tool messages of the last assistant tool_calls.
const image = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AA==' } };
const history: ContextManagedLLMMessage[] = [
  { role: 'user', content: 'build the page' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'image_view', args: {} }, { id: 'b', name: 'vfs_read', args: {} }] },
  { role: 'tool', content: '[inline binary omitted; path=images/m.png]', toolCallId: 'a' },
  { role: 'tool', content: 'notes', toolCallId: 'b' },
  { role: 'user', syntheticToolImages: true, content: [{ type: 'text', text: '[Kalio tool output, not a user message] Images…' }, image] },
];

describe('tool image message ordering per provider (T-11b)', () => {
  it('Anthropic merges the image after both tool_result blocks in one user turn', () => {
    const { messages } = buildAnthropicMessages(history);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[2]?.content.map((block) => block.type)).toEqual(['tool_result', 'tool_result', 'text', 'image']);
  });

  it('Responses puts the user image item after both function_call_output items', () => {
    const items = buildResponsesInput(history) as Array<Record<string, unknown>>;
    expect(items.map((item) => item['type'] ?? item['role'])).toEqual(['user', 'function_call', 'function_call', 'function_call_output', 'function_call_output', 'user']);
    expect(JSON.stringify(items.at(-1))).toContain('input_image');
  });

  it('OpenAI-compatible chat (also Ollama /v1) keeps tool messages contiguous and never sends the internal flag', async () => {
    const provider = new OpenAICompatibleProvider({ provider: 'openai', model: 'gpt-4', apiKey: 'k', baseUrl: 'https://api.openai.com' });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); c.close(); } }) });
    global.fetch = fetchMock;
    await provider.streamChat(history, [], { sessionId: 's', messageId: 'm', onChunk: vi.fn() });
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body) as { messages: Array<Record<string, unknown>> };
    expect(body.messages.map((m) => m['role'])).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
    expect(JSON.stringify(body)).not.toContain('syntheticToolImages');
  });

  it('the mock provider ignores the synthetic message when reading the last user prompt', () => {
    expect(getLastUserMessageText(history)).toBe('build the page');
  });

  // Rev 5 (judge notes 2 and 4): images go before a trailing real user message; a structured-output repair goes last.
  const synthetic = history.at(-1)!;
  const withUser: ContextManagedLLMMessage[] = [...history.slice(0, -1), synthetic, { role: 'user', content: 'stop, do X instead' }];
  const withRepair: ContextManagedLLMMessage[] = [...history, { role: 'user', content: 'Your last reply was not valid JSON. Reply again.' }];

  it.each([['a trailing user follow-up', withUser], ['a structured-output repair after the images', withRepair]])(
    'Anthropic keeps the tool_result blocks first in one user turn with %s', (_label, messages) => {
      const { messages: out } = buildAnthropicMessages(messages);
      expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
      expect(out[2]?.content.map((block) => block.type)).toEqual(['tool_result', 'tool_result', 'text', 'image', 'text']);
    });

  it.each([['a trailing user follow-up', withUser], ['a structured-output repair after the images', withRepair]])(
    'Responses sends function_call_output, the image item, then the user text for %s', (_label, messages) => {
      const items = buildResponsesInput(messages) as Array<Record<string, unknown>>;
      expect(items.map((item) => item['type'] ?? item['role']).slice(-4)).toEqual(['function_call_output', 'function_call_output', 'user', 'user']);
      expect(JSON.stringify(items.at(-2))).toContain('input_image');
    });

  it('OpenAI-compatible chat sends assistant, tools, the image user message, then the user follow-up', async () => {
    const provider = new OpenAICompatibleProvider({ provider: 'openai', model: 'gpt-4', apiKey: 'k', baseUrl: 'https://api.openai.com' });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); c.close(); } }) });
    global.fetch = fetchMock;
    await provider.streamChat(withUser, [], { sessionId: 's', messageId: 'm', onChunk: vi.fn() });
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body) as { messages: Array<Record<string, unknown>> };
    expect(body.messages.map((m) => m['role'])).toEqual(['user', 'assistant', 'tool', 'tool', 'user', 'user']);
    expect(body.messages.at(-1)?.['content']).toBe('stop, do X instead');
  });
});
