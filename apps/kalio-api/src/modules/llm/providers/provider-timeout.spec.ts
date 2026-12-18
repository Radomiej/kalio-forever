import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseOpenAICompatibleProvider } from './base-openai-compatible.provider';
import { AnthropicProvider } from './anthropic.provider';

const provider = () => new BaseOpenAICompatibleProvider('test', '', 'local', 'http://local.test/v1');
const options = () => ({ sessionId: 's', messageId: 'm', onChunk: vi.fn() });

afterEach(() => vi.unstubAllGlobals());

describe('provider request timeout', () => {
  it('aborts each stalled attempt at the configured deadline and reports LLM_TIMEOUT', async () => {
    let attempts = 0;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      attempts++;
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(provider().streamChat([], [], { ...options(), requestTimeoutMs: 15 }))
      .rejects.toMatchObject({ code: 'LLM_TIMEOUT' });
    expect(attempts).toBe(3);
  }, 2000);

  it('allows a slow response within the configured deadline', async () => {
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response('data: [DONE]\n\n')), 30);
      init.signal!.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
    }));
    await expect(provider().streamChat([], [], { ...options(), requestTimeoutMs: 100 })).resolves.toEqual([]);
  });

  it('reports a timeout during the response stream without replaying partial output', async () => {
    let attempts = 0;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      attempts++;
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
          init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason), { once: true });
        },
      })));
    });
    await expect(provider().streamChat([], [], { ...options(), requestTimeoutMs: 15 }))
      .rejects.toMatchObject({ code: 'LLM_TIMEOUT' });
    expect(attempts).toBe(1);
  }, 2000);

  it('keeps user cancellation immediate and does not retry it', async () => {
    const controller = new AbortController();
    let attempts = 0;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      attempts++;
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      controller.abort();
    }));
    await expect(provider().streamChat([], [], { ...options(), requestTimeoutMs: 100, abortSignal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(attempts).toBe(1);
  });

  // T-66: the timeout is an inactivity limit, so a long stream that keeps sending data survives it.
  const tricklingStream = (lines: string[], gapMs: number, init: RequestInit) => new Response(new ReadableStream({
    async start(controller) {
      init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason), { once: true });
      for (const line of lines) {
        await new Promise((resolve) => setTimeout(resolve, gapMs));
        if (init.signal!.aborted) return;
        controller.enqueue(new TextEncoder().encode(line));
      }
      controller.close();
    },
  }));

  it('keeps an OpenAI-compatible stream alive past the limit while chunks keep arriving', async () => {
    const lines = Array.from({ length: 8 }, () => 'data: {"choices":[{"delta":{"content":"x"}}]}\n\n').concat('data: [DONE]\n\n');
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => Promise.resolve(tricklingStream(lines, 15, init)));
    const opts = options();
    await expect(provider().streamChat([], [], { ...opts, requestTimeoutMs: 60 })).resolves.toEqual([]);
    expect(opts.onChunk.mock.calls.filter(([c]) => c.delta === 'x')).toHaveLength(8);
  }, 2000);

  it('keeps an Anthropic stream alive past the limit while events keep arriving', async () => {
    const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const lines = [
      event('message_start', { message: { usage: { input_tokens: 1, output_tokens: 0 } } }),
      ...Array.from({ length: 6 }, () => event('ping', {})),
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }),
      event('content_block_stop', { index: 0 }),
      event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }),
      event('message_stop', {}),
    ];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => Promise.resolve(tricklingStream(lines, 15, init)));
    const opts = options();
    await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], { ...opts, requestTimeoutMs: 60 }))
      .resolves.toEqual([]);
    expect(opts.onChunk.mock.calls.some(([c]) => c.delta === 'ok')).toBe(true);
  }, 2000);

  it('aborts an Anthropic stream that goes silent for longer than the limit', async () => {
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: ping\ndata: {"type":"ping"}\n\n'));
        init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason), { once: true });
      },
    }))));
    await expect(new AnthropicProvider('k', 'm').streamChat([{ role: 'user', content: 'x' }], [], { ...options(), requestTimeoutMs: 20 }))
      .rejects.toMatchObject({ code: 'LLM_TIMEOUT' });
  }, 2000);
});
