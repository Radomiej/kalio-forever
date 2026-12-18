import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildResponsesInput, buildResponsesRequestBody } from './openai-responses.mapping';
import { OpenAIProvider } from './openai.provider';

// Regression (T-49): stateless /v1/responses (store: false) needs every returned reasoning item replayed with the
// following function calls; dropping them made gpt-6.x judges re-plan from scratch each tool iteration (42-call loops).
function sse(...events: Array<Record<string, unknown>>): string {
  return events.map((e) => `event: ${String(e['type'])}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}
function stubFetch(payload: string): ReturnType<typeof vi.fn> {
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(payload)); c.close(); } });
  const fn = vi.fn().mockResolvedValue({ ok: true, status: 200, body: stream });
  vi.stubGlobal('fetch', fn);
  return fn;
}
const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'ENC', summary: [] };
const call = { type: 'function_call', id: 'fc_1', call_id: 'call_rs_1', name: 'image_view', arguments: '{"path":"a.png"}' };

describe('Responses reasoning replay', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('asks for encrypted reasoning content', () => {
    const body = JSON.parse(buildResponsesRequestBody('gpt-6.1-terra', [{ role: 'user', content: 'hi' }], [], {})) as Record<string, unknown>;
    expect(body['include']).toEqual(['reasoning.encrypted_content']);
  });

  it('replays the reasoning item streamed with a function call before that call on the next request', async () => {
    stubFetch(sse(
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
      { type: 'response.output_item.added', output_index: 1, item: { ...call, arguments: '' } },
      { type: 'response.output_item.done', output_index: 1, item: call },
      { type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } },
    ));
    const provider = new OpenAIProvider('key', 'gpt-6.1-terra', 'https://api.openai.com/v1');
    const calls = await provider.streamChat([{ role: 'user', content: 'judge' }], [], { sessionId: 's', messageId: 'm', onChunk: () => undefined });
    expect(calls.map((c) => c.id)).toEqual(['call_rs_1']);

    const input = buildResponsesInput([
      { role: 'user', content: 'judge' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_rs_1', name: 'image_view', args: { path: 'a.png' } }] },
      { role: 'tool', content: 'ok', toolCallId: 'call_rs_1' },
    ]);
    expect(input).toEqual([
      { role: 'user', content: 'judge' },
      reasoning,
      { type: 'function_call', call_id: 'call_rs_1', name: 'image_view', arguments: '{"path":"a.png"}' },
      { type: 'function_call_output', call_id: 'call_rs_1', output: 'ok' },
    ]);
  });

  it('replays nothing for calls whose reasoning was never seen (e.g. after a restart)', () => {
    const input = buildResponsesInput([
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_unknown', name: 't', args: {} }] },
    ]);
    expect(input).toEqual([{ type: 'function_call', call_id: 'call_unknown', name: 't', arguments: '{}' }]);
  });
});
