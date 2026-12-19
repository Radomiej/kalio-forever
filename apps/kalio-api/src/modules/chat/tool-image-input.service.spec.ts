import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { LLMProviderError } from '../llm/providers/base-openai-compatible.provider';
import { isImageInputRejection, selectToolImageRefs, ToolImageInputService, type ToolImageContext } from './tool-image-input.service';

const msg = (partial: Partial<ChatMessage> & Pick<ChatMessage, 'role'>, i: number): ChatMessage => ({
  id: `m${i}`, sessionId: 's', content: '', createdAt: i, ...partial,
});
const image = (path = 'images/m.png', extra: Record<string, unknown> = {}) => JSON.stringify({
  output_type: 'image', path, vfs_session_id: 'vfs', image_url: `/api/sessions/vfs/vfs/serve?path=${encodeURIComponent(path)}`, ...extra,
});
function run(results: Array<{ id: string; name: string; content?: string }>, opts: { turnId?: string; trailing?: ChatMessage[] } = {}): ChatMessage[] {
  const rows: ChatMessage[] = [
    msg({ role: 'user', content: 'build', turnId: 't1', promptMessageId: 'm0' }, 0),
    msg({ role: 'assistant', turnId: opts.turnId ?? 't1', toolCalls: results.map(({ id, name }) => ({ id, name, args: {} })) }, 1),
    ...results.filter((r) => r.content !== undefined).map((r, i) => msg({ role: 'tool_result', toolCallId: r.id, content: r.content ?? '', turnId: 't1' }, 2 + i)),
  ];
  return [...rows, ...(opts.trailing ?? [])];
}
const preparedFor = (rows: ChatMessage[]): ContextManagedLLMMessage[] => rows.flatMap((row) => (
  row.role === 'tool_result' ? [{ role: 'tool' as const, content: '[marker]', toolCallId: row.toolCallId }] : []));
const select = (rows: ChatMessage[], extra: Partial<Parameters<typeof selectToolImageRefs>[0]> = {}) => selectToolImageRefs({
  rawMessages: rows, prepared: preparedFor(rows), turnId: 't1', vfsSessionId: 'vfs', sessionId: 's', ...extra,
});

describe('selectToolImageRefs (T-11b §9, rev 5 §12–§13)', () => {
  it('selects native image results of a complete run in the current turn, cancelled siblings included', () => {
    const rows = run([
      { id: 'a', name: 'image_view', content: image() },
      { id: 'b', name: 'vfs_read', content: JSON.stringify({ status: 'cancelled', errorMessage: 'not approved' }) },
    ]);
    expect(select(rows)).toEqual([{ callId: 'a', toolName: 'image_view', path: 'images/m.png', mimeType: 'image/png' }]);
  });

  it('returns every eligible image of the turn oldest first; the cap of 2 is applied when preparing (W3)', () => {
    const rows = run(['1', '2', '3'].map((id) => ({ id, name: 'image_view', content: image(`images/${id}.png`) })));
    expect(select(rows).map((ref) => ref.callId)).toEqual(['1', '2', '3']);
  });

  it('keeps an image from an earlier iteration of the same turn after later tool runs (W1, retest 4 shape)', () => {
    const rows = [
      ...run([{ id: 'v', name: 'image_view', content: image('images/design/mockup.png') }]),
      msg({ role: 'assistant', turnId: 't1', toolCalls: [{ id: 'w1', name: 'vfs_write', args: {} }] }, 10),
      msg({ role: 'tool_result', toolCallId: 'w1', content: '{"ok":true}', turnId: 't1' }, 11),
      msg({ role: 'assistant', turnId: 't1', toolCalls: [{ id: 'w2', name: 'vfs_write', args: {} }] }, 12),
      msg({ role: 'tool_result', toolCallId: 'w2', content: '{"ok":true}', turnId: 't1' }, 13),
    ];
    expect(select(rows).map((ref) => ref.path)).toEqual(['images/design/mockup.png']);
  });

  it('keeps the newest successful call per normalized path (W2, L5)', () => {
    const rows = [
      ...run([{ id: 'a', name: 'image_view', content: image('./images/m.png') }, { id: 'b', name: 'image_view', content: image('images/n.png') }]),
      msg({ role: 'assistant', turnId: 't1', toolCalls: [{ id: 'c', name: 'image_view', args: {} }, { id: 'd', name: 'image_view', args: {} }] }, 10),
      msg({ role: 'tool_result', toolCallId: 'c', content: image('images/m.png'), turnId: 't1' }, 11),
      msg({ role: 'tool_result', toolCallId: 'd', content: JSON.stringify({ status: 'error', errorMessage: 'gone', path: 'images/n.png' }), turnId: 't1' }, 12),
    ];
    expect(select(rows).map((ref) => `${ref.callId}:${ref.path}`)).toEqual(['b:images/n.png', 'c:images/m.png']);
  });

  it('attaches images when the history ends with an in-turn user message (L3, W5 inverted)', () => {
    const rows = run([{ id: 'a', name: 'image_view', content: image() }], { trailing: [msg({ role: 'user', content: 'approved', turnId: 't1' }, 9)] });
    expect(select(rows)).toHaveLength(1);
  });

  it('pairs a result with the nearest preceding assistant call of this session and turn (L4 collisions)', () => {
    const rows = [
      msg({ role: 'assistant', turnId: 'old', toolCalls: [{ id: 'x', name: 'image_view', args: {} }] }, 0),
      msg({ role: 'tool_result', toolCallId: 'x', content: image('images/old.png'), turnId: 'old' }, 1),
      msg({ role: 'user', content: 'go', turnId: 't1' }, 2),
      msg({ role: 'assistant', turnId: 't1', toolCalls: [{ id: 'x', name: 'vfs_read', args: {} }] }, 3),
      msg({ role: 'tool_result', toolCallId: 'x', content: image('images/fake.png'), turnId: 't1' }, 4),
    ];
    expect(select(rows)).toEqual([]);
  });

  it('ignores parent-session rows that share the turn id (L4, judge note 6)', () => {
    const parent = run([{ id: 'a', name: 'image_view', content: image() }]).map((row) => ({ ...row, sessionId: 'parent' }));
    expect(select(parent)).toEqual([]);
    const child = run([{ id: 'a', name: 'image_view', content: image('images/m.png', { vfs_session_id: 'child-vfs' }) }])
      .map((row) => ({ ...row, sessionId: 'child' }));
    expect(select([...parent, ...child], { sessionId: 'child', vfsSessionId: 'child-vfs' })).toHaveLength(1);
  });

  it.each([
    ['an incomplete run (HITL pending sibling)', run([{ id: 'a', name: 'image_view', content: image() }, { id: 'b', name: 'vfs_write' }])],
    ['an incomplete later run whose call id collides with an earlier result (judge note 3)', [
      ...run([{ id: 'a', name: 'image_view', content: image() }]),
      msg({ role: 'assistant', turnId: 't1', toolCalls: [{ id: 'a', name: 'vfs_write', args: {} }] }, 10),
    ]],
    ['a history ending with an assistant row (judge note 5)', run([{ id: 'a', name: 'image_view', content: image() }], { trailing: [msg({ role: 'assistant', content: 'done', turnId: 't1' }, 9)] })],
    ['another turn', run([{ id: 'a', name: 'image_view', content: image() }], { turnId: 'old' })],
    ['a non-native tool name', run([{ id: 'a', name: 'mcp__x__image_view', content: image() }])],
    ['a foreign VFS session', run([{ id: 'a', name: 'image_view', content: image('images/m.png', { vfs_session_id: 'other' }) }])],
    ['a result without vfs_session_id (required since T-08, L4)', run([{ id: 'a', name: 'image_generate', content: JSON.stringify({ output_type: 'image', path: 'images/l.jpg', image_url: 'data:image/jpeg;base64,AA==' }) }])],
    ['an error result', run([{ id: 'a', name: 'image_generate', content: JSON.stringify({ status: 'error', errorMessage: 'x' }) }])],
  ])('selects nothing for %s', (_label, rows) => {
    expect(select(rows)).toEqual([]);
  });

  it('selects nothing for an image of an earlier turn (W4)', () => {
    const rows = run([{ id: 'a', name: 'image_view', content: image() }], { trailing: [msg({ role: 'user', content: 'next', turnId: 't2' }, 9)] });
    expect(select(rows, { turnId: 't2' })).toEqual([]);
  });

  it('gives legacy assistant rows without a turn id no images', () => {
    const rows = run([{ id: 'a', name: 'image_view', content: image() }]);
    delete rows[1]!.turnId;
    expect(select(rows)).toEqual([]);
  });

  it('skips results that compaction removed from the prepared history (W7)', () => {
    const rows = run([{ id: 'a', name: 'image_view', content: image() }]);
    expect(select(rows, { prepared: [] })).toEqual([]);
  });

  it('isolated sub-agent: a row from its own child VFS session is attached (V13)', () => {
    const rows = run([{ id: 'a', name: 'image_view', content: image('images/m.png', { vfs_session_id: 'child-vfs' }) }]);
    expect(select(rows, { vfsSessionId: 'child-vfs' })).toHaveLength(1);
  });
});

describe('isImageInputRejection (fixtures shaped as each provider formats errors)', () => {
  const err = (code: ConstructorParameters<typeof LLMProviderError>[0], message: string) => new LLMProviderError(code, message);
  it.each([
    ['OpenAI chat', '[openai] LLM request failed: 400 Bad Request - {"error":{"message":"Invalid content type. image_url is only supported by certain models."}}'],
    ['Responses', '[openai] LLM request failed: 400 Bad Request - {"error":{"message":"input_image is not supported for this model"}}'],
    ['Anthropic', '[anthropic] LLM request failed: 400 Bad Request - {"type":"error","error":{"message":"This model does not support images"}}'],
    ['Ollama', '[ollama] LLM request failed: 400 Bad Request - {"error":"image input is not supported by llama3"}'],
    ['gateway 404', '[openrouter] LLM request failed: 404 Not Found - {"error":{"message":"No endpoints found that support vision"}}'],
  ])('accepts %s', (_name, message) => {
    expect(isImageInputRejection(err('LLM_ERROR', message))).toBe(true);
  });

  it.each([
    ['tool schema error naming image_generate', err('LLM_ERROR', '[openai] LLM request failed: 400 Bad Request - invalid schema for function image_generate')],
    ['context length', err('LLM_ERROR', '[openai] LLM request failed: 400 Bad Request - maximum context length exceeded; image_url tokens')],
    ['rate limit', err('LLM_RATE_LIMIT', '[openai] LLM request failed: 429 - vision quota')],
    ['server error', err('LLM_PROVIDER_DOWN', '[openai] LLM request failed: 500 - vision backend down')],
    ['no status in message', err('LLM_ERROR', 'vision not supported')],
    ['plain Error', new Error('400 vision not supported')],
  ])('rejects %s', (_name, error) => {
    expect(isImageInputRejection(error)).toBe(false);
  });
});

describe('ToolImageInputService', () => {
  const part = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AA==' } };
  function service(opts: { mode?: 'auto' | 'off'; window?: number; hydrate?: () => Promise<unknown> } = {}) {
    const hydrator = { hydrate: vi.fn(opts.hydrate ?? (async () => [part])) };
    const credentials = {
      getToolImageInput: vi.fn(async () => ({ mode: opts.mode ?? 'auto', updatedAt: 0 })),
      getContextWindowSize: vi.fn(async () => opts.window ?? 200_000),
    };
    const audit = { log: vi.fn(async () => 'id') };
    return { svc: new ToolImageInputService(hydrator as never, credentials as never, audit as never), hydrator, credentials, audit };
  }
  const rows = run([{ id: 'a', name: 'image_view', content: image() }]);
  const ctx = (extra: Partial<ToolImageContext> = {}): ToolImageContext => ({
    rawMessages: rows, prepared: preparedFor(rows), turnId: 't1', vfsSessionId: 'vfs', sessionId: 's',
    provider: 'anthropic', model: 'claude', toolMetas: [], ...extra,
  });
  const providerRejection = new LLMProviderError('LLM_ERROR', '[anthropic] LLM request failed: 400 Bad Request - model does not support images');

  it('logs which tool images reach the model and which the context budget drops (T-11 observability)', async () => {
    const info = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await service().svc.prepare(ctx({ iteration: 3 }));
    expect(info).toHaveBeenCalledWith(expect.stringContaining('Attached 1 tool image(s) to the model request (session s, turn t1, iteration 3): ["images/m.png"]'));
    await service({ window: 1_000 }).svc.prepare(ctx());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Dropped 1 tool image(s) over the context budget (session s, turn t1): ["images/m.png"]'));
    info.mockRestore();
    warn.mockRestore();
  });

  it('still attaches the image next to a wide same-turn read on a 32k window (T-13 F11)', async () => {
    const { svc } = service({ window: 32_000 });
    const wideRead = { role: 'tool' as const, toolCallId: 'r', content: JSON.stringify({ filePath: 'notes.md', content: 'x '.repeat(6_400) }) };
    const plan = await svc.prepare(ctx({ prepared: [wideRead, ...preparedFor(rows)] }));
    expect(plan.extra).toHaveLength(1);
  });

  it('attaches a labelled synthetic image message that names the marker, with one caption per image (W10, L9)', async () => {
    const { svc, hydrator } = service();
    const plan = await svc.prepare(ctx());
    expect(hydrator.hydrate).toHaveBeenCalledWith('vfs', [{ path: 'images/m.png', mimeType: 'image/png' }]);
    expect(plan.extra).toHaveLength(1);
    expect(plan.extra[0]).toMatchObject({ role: 'user', syntheticToolImages: true });
    const content = plan.extra[0]?.content as Array<{ type: string; text?: string }>;
    expect(content.map((p) => p.type)).toEqual(['text', 'text', 'image_url']);
    expect(content[0]?.text).toContain('[Kalio tool output, not a user message]');
    expect(content[0]?.text).toContain('[inline binary omitted; path=');
    expect(content[1]?.text).toBe('Image: image_view (call "a"): "images/m.png"');
  });

  it('attaches the newest eight of nine images and says which one is not shown and why (W3, L2, T-77 cap)', async () => {
    const ids = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
    const nine = run(ids.map((id) => ({ id, name: 'image_view', content: image(`images/${id}.png`) })));
    const { svc, hydrator } = service();
    const plan = await svc.prepare(ctx({ rawMessages: nine, prepared: preparedFor(nine) }));
    expect(hydrator.hydrate.mock.calls.map((call: unknown[]) => (call[1] as Array<{ path: string }>)[0]?.path)).toEqual(ids.slice(1).reverse().map((id) => `images/${id}.png`));
    const content = plan.extra[0]?.content as Array<{ type: string; text?: string }>;
    expect(content.filter((p) => p.type === 'image_url')).toHaveLength(8);
    expect(content[1]?.text).toBe('Image: image_view (call "2"): "images/2.png"');
    expect(plan.extra[1]?.content).toContain('Not shown now: "images/1.png" (limit of 8 images). Call image_view again if you need it.');
    expect(plan.fallback?.paths).toEqual(ids.slice(1).map((id) => `images/${id}.png`));
  });

  it('falls back to the next older image when the newest file is unavailable, without retry advice (L5, judge note 1)', async () => {
    const two = run(['1', '2'].map((id) => ({ id, name: 'image_view', content: image(`images/${id}.png`) })));
    const { svc } = service({ hydrate: async (...args: unknown[]) => {
      if ((args[1] as Array<{ path: string }>)[0]?.path === 'images/2.png') throw new Error('missing');
      return [part];
    } });
    const plan = await svc.prepare(ctx({ rawMessages: two, prepared: preparedFor(two) }));
    const text = JSON.stringify(plan.extra.map((m) => m.content));
    expect(plan.fallback?.paths).toEqual(['images/1.png']);
    expect(text).toContain('Not shown now: \\"images/2.png\\" (file unavailable).');
    expect(text).not.toContain('file unavailable). Call image_view again');
  });

  it('keeps the newest image when the budget fits one of two and tells the model not to re-request the other (W8, T-42)', async () => {
    const two = run(['1', '2'].map((id) => ({ id, name: 'image_view', content: image(`images/${id}.png`) })));
    const { svc } = service({ window: 6_000 });
    const plan = await svc.prepare(ctx({ rawMessages: two, prepared: preparedFor(two) }));
    expect(plan.fallback?.paths).toEqual(['images/2.png']);
    const text = JSON.stringify(plan.extra.map((m) => m.content));
    // T-42: a budget drop forbids re-requesting the image (re-viewing it only pushed out the other one).
    expect(text).toContain('Not shown now: \\"images/1.png\\" (context budget). It does not fit in this request next to \\"images/2.png\\".');
    expect(text).toContain('Do not call image_view for \\"images/1.png\\" again in this turn');
    expect(text).not.toContain('Call image_view again if you need it');
  });

  it.each([
    ['window too small for one image', { window: 4_000 }, 'Not shown now: "images/m.png" (context budget). Pixels are unavailable in this context; work from the text in tool results.'],
    ['hydration failure', { hydrate: async () => { throw new Error('missing'); } }, 'Not shown now: "images/m.png" (file unavailable).'],
  ])('sends exactly one text-only message with no retry advice for %s (judge note 1)', async (_label, opts, line) => {
    const plan = await service(opts).svc.prepare(ctx());
    expect(plan.extra).toHaveLength(1);
    expect(typeof plan.extra[0]?.content).toBe('string');
    expect(plan.extra[0]?.content).toContain(line);
    expect(plan.extra[0]?.content).not.toContain('Call image_view again');
    expect(plan.fallback).toBeUndefined();
  });

  it.each([
    ['setting off', { mode: 'off' as const }, {}],
    ['native runtime', {}, { executionProfileKind: 'codex-app-server' }],
    ['provider completes turn', {}, { providerCompletesTurn: true }],
  ])('attaches nothing for %s', async (_label, opts, extra) => {
    const { svc } = service(opts);
    expect((await svc.prepare(ctx(extra))).extra).toEqual([]);
  });

  it('places the images before a trailing real user message, also on the plain retry (judge note 4)', async () => {
    const withUser = run([{ id: 'a', name: 'image_view', content: image() }], { trailing: [msg({ role: 'user', content: 'stop, do X instead', turnId: 't1' }, 9)] });
    const prepared: ContextManagedLLMMessage[] = [...preparedFor(withUser), { role: 'user', content: 'stop, do X instead' }];
    const { svc } = service();
    const plan = await svc.prepare(ctx({ rawMessages: withUser, prepared }));
    const stream = vi.fn(async (messages: ContextManagedLLMMessage[]) => {
      if (messages.some((m) => Array.isArray(m.content))) throw providerRejection;
    });
    await svc.send(plan, prepared, stream, { allowed: () => true, reset: vi.fn(), sessionId: 's' });
    for (const call of stream.mock.calls) {
      expect(call[0].map((m) => (m.syntheticToolImages ? 'synthetic' : m.role))).toEqual(['tool', 'synthetic', 'user']);
    }
  });

  it('retries once without images, tells the model, and remembers the model only after the plain attempt succeeds', async () => {
    const { svc, audit } = service();
    const plan = await svc.prepare(ctx());
    const stream = vi.fn(async (messages: ContextManagedLLMMessage[]) => {
      if (messages.some((m) => Array.isArray(m.content))) throw providerRejection;
    });
    const reset = vi.fn();
    await svc.send(plan, [], stream, { allowed: () => true, reset, sessionId: 's', turnId: 't1' });
    expect(stream).toHaveBeenCalledTimes(2);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(stream.mock.calls[1]?.[0]).toEqual([expect.objectContaining({ syntheticToolImages: true, content: expect.stringContaining('This model rejected image input') })]);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'tool_image_input_rejected', data: { provider: 'anthropic', model: 'claude' } }));
    const next = await svc.prepare(ctx());
    expect(next.fallback).toBeUndefined();
    expect(next.extra[0]?.content).toEqual(expect.stringContaining('This model rejected image input'));
    expect(next.extra[0]?.content).not.toContain('Not shown now');
  });

  it('does not retry after output started, executions ran or a non-image error', async () => {
    const { svc } = service();
    const plan = await svc.prepare(ctx());
    const stream = vi.fn(async () => { throw providerRejection; });
    await expect(svc.send(plan, [], stream, { allowed: () => false, reset: vi.fn(), sessionId: 's' })).rejects.toBe(providerRejection);
    const other = new LLMProviderError('LLM_RATE_LIMIT', '429');
    await expect(svc.send(plan, [], vi.fn(async () => { throw other; }), { allowed: () => true, reset: vi.fn(), sessionId: 's' })).rejects.toBe(other);
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('rethrows the original refusal and remembers nothing when the plain retry also fails', async () => {
    const { svc, audit } = service();
    const plan = await svc.prepare(ctx());
    const stream = vi.fn(async (messages: ContextManagedLLMMessage[]) => {
      throw messages.some((m) => Array.isArray(m.content)) ? providerRejection : new LLMProviderError('LLM_PROVIDER_DOWN', '503');
    });
    await expect(svc.send(plan, [], stream, { allowed: () => true, reset: vi.fn(), sessionId: 's' })).rejects.toBe(providerRejection);
    expect(audit.log).not.toHaveBeenCalled();
    expect((await svc.prepare(ctx())).fallback).toBeDefined();
  });

  it('hands a structured-output error from the plain retry to the repair path and remembers the refusal (J8)', async () => {
    const { svc } = service();
    const plan = await svc.prepare(ctx());
    const structured = new LLMProviderError('LLM_BAD_STRUCTURED_OUTPUT', 'bad json');
    const stream = vi.fn(async (messages: ContextManagedLLMMessage[]) => {
      throw messages.some((m) => Array.isArray(m.content)) ? providerRejection : structured;
    });
    await expect(svc.send(plan, [], stream, { allowed: () => true, reset: vi.fn(), sessionId: 's' })).rejects.toBe(structured);
    expect((await svc.prepare(ctx())).fallback).toBeUndefined();
  });

  it('forgets a remembered refusal when the setting is saved again', async () => {
    const { svc, credentials } = service();
    const plan = await svc.prepare(ctx());
    await svc.send(plan, [], vi.fn(async (m: ContextManagedLLMMessage[]) => { if (m.some((x) => Array.isArray(x.content))) throw providerRejection; }),
      { allowed: () => true, reset: vi.fn(), sessionId: 's' });
    credentials.getToolImageInput.mockResolvedValue({ mode: 'auto', updatedAt: Date.now() + 1 });
    expect((await svc.prepare(ctx())).fallback).toBeDefined();
  });
});
