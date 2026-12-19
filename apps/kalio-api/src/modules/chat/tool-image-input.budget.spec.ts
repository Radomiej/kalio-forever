import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { estimateMessageTokens } from './llm-history.utils';
import { ToolImageInputService, type ToolImageContext } from './tool-image-input.service';

/** T-42: docs/spec/tool-image-context-budget.md. Live shape: judge comparing a 1024² reference with a 1024² render. */
const REF = 'refs/uploads/ref.png';
const RENDER = 'renders/character_v2/views.png';
let png1024 = '';

beforeAll(async () => {
  const buffer = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer();
  png1024 = `data:image/png;base64,${buffer.toString('base64')}`;
});
afterEach(() => vi.restoreAllMocks());

const result = (path: string) => JSON.stringify({ output_type: 'image', path, vfs_session_id: 'vfs', quality: 'high' });
/** One assistant row per image_view call, all in turn t1, like the judge's iterations. */
function views(paths: string[]): ChatMessage[] {
  const rows: ChatMessage[] = [{ id: 'u', sessionId: 's', role: 'user', content: 'judge', turnId: 't1', createdAt: 0 }];
  paths.forEach((path, i) => {
    rows.push({ id: `a${i}`, sessionId: 's', role: 'assistant', content: '', turnId: 't1', createdAt: 2 * i + 1, toolCalls: [{ id: `c${i}`, name: 'image_view', args: { path } }] });
    rows.push({ id: `r${i}`, sessionId: 's', role: 'tool_result', content: result(path), toolCallId: `c${i}`, turnId: 't1', createdAt: 2 * i + 2 });
  });
  return rows;
}
function preparedFor(rows: ChatMessage[], before: ContextManagedLLMMessage[] = []): ContextManagedLLMMessage[] {
  return [...before, ...rows.map((row): ContextManagedLLMMessage => (row.role === 'tool_result'
    ? { role: 'tool', content: '[inline binary omitted; path=x]', toolCallId: row.toolCallId }
    : row.role === 'assistant' ? { role: 'assistant', content: '', toolCalls: row.toolCalls } : { role: 'user', content: row.content }))];
}
/** A context window whose image budget (safe target − prepared history) is `budget` tokens. */
const windowFor = (prepared: ContextManagedLLMMessage[], budget: number) =>
  Math.ceil((prepared.reduce((sum, m) => sum + estimateMessageTokens(m), 0) + budget) / 0.8);

function service(window: number) {
  const hydrate = vi.fn(async () => [{ type: 'image_url' as const, image_url: { url: png1024 } }]);
  const credentials = { getToolImageInput: vi.fn(async () => ({ mode: 'auto', updatedAt: 0 })), getContextWindowSize: vi.fn(async () => window) };
  return new ToolImageInputService({ hydrate } as never, credentials as never);
}
const ctx = (rows: ChatMessage[], prepared: ContextManagedLLMMessage[]): ToolImageContext => ({
  rawMessages: rows, prepared, turnId: 't1', vfsSessionId: 'vfs', sessionId: 's', provider: 'openai', model: 'gpt-6.1-terra', toolMetas: [],
});
// T-77: one message per anchored image block plus an optional trailing note; read them all in order.
const texts = (plan: { extra: ContextManagedLLMMessage[] }) => plan.extra.flatMap(({ content }) => (
  typeof content === 'string' ? [content] : content.map((part) => (part.type === 'text' ? part.text : 'IMAGE'))));
const shown = (plan: { extra: ContextManagedLLMMessage[] }) => texts(plan).filter((t) => t.startsWith('Image:')).map((t) => t.match(/"([^"]+)"$|"([^"]+)" \(/)?.slice(1).find(Boolean));

describe('T-42 image context budget', () => {
  it('attaches reference and render together at every iteration of the alternation, instead of dropping the older one', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // 4 000 tokens of slack: the flat 3 300 reserve admitted one image; two real 1024² images cost 2 × 1 399.
    for (const paths of [[REF, RENDER], [REF, RENDER, REF], [REF, RENDER, REF, RENDER]]) {
      const rows = views(paths);
      const prepared = preparedFor(rows);
      const plan = await service(windowFor(prepared, 4_000)).prepare(ctx(rows, prepared));
      expect(new Set(shown(plan))).toEqual(new Set([REF, RENDER]));
      expect(texts(plan).join('\n')).not.toContain('Not shown now');
    }
  });

  it('trims older-turn history for this request to make room for both images (compaction reserved nothing for them)', async () => {
    const rows = views([REF, RENDER]);
    const older: ContextManagedLLMMessage[] = [
      { role: 'user', content: 'earlier turn' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'old', name: 'vfs_read', args: {} }] },
      { role: 'tool', toolCallId: 'old', content: 'x'.repeat(20_000) },
    ];
    const prepared = preparedFor(rows, older);
    const plan = await service(windowFor(prepared, 200)).prepare(ctx(rows, prepared));
    expect(new Set(shown(plan))).toEqual(new Set([REF, RENDER]));
    expect(plan.history?.some((m) => m.role === 'tool' && m.toolCallId === 'old')).toBe(false);
    expect(plan.history?.filter((m) => m.role === 'tool').map((m) => m.toolCallId)).toEqual(['c0', 'c1']);
    const stream = vi.fn(async (_messages: ContextManagedLLMMessage[]) => undefined);
    await service(1).send(plan, prepared, stream, { allowed: () => true, reset: vi.fn(), sessionId: 's' });
    expect(stream.mock.calls[0]?.[0].some((m) => m.role === 'tool' && m.toolCallId === 'old')).toBe(false);
  });

  it('never makes room by compacting away the tool calls of the images it attaches (in-turn user message moves the anchor)', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const rows: ChatMessage[] = [
      ...views([REF, RENDER]),
      { id: 'ar', sessionId: 's', role: 'assistant', content: '', turnId: 't1', createdAt: 97, toolCalls: [{ id: 'read', name: 'vfs_read', args: {} }] },
      { id: 'rr', sessionId: 's', role: 'tool_result', content: 'read', toolCallId: 'read', turnId: 't1', createdAt: 98 },
      { id: 'ok', sessionId: 's', role: 'user', content: 'approved', turnId: 't1', createdAt: 99 },
    ];
    // Compaction anchors on the last user message, so the image calls are older than a large read it could remove.
    const prepared = preparedFor(rows).map((m) => (m.role === 'tool' && m.toolCallId === 'read' ? { ...m, content: 'x'.repeat(20_000) } : m));
    const plan = await service(windowFor(prepared, 200)).prepare(ctx(rows, prepared));
    expect(plan.history).toBeUndefined();
    expect(plan.extra).toHaveLength(1);
  });

  it('downscales both images when the active turn leaves too little room for full size', async () => {
    const rows = views([REF, RENDER]);
    const prepared = preparedFor(rows);
    const plan = await service(windowFor(prepared, 1_600)).prepare(ctx(rows, prepared));
    const lines = texts(plan);
    expect(new Set(shown(plan))).toEqual(new Set([REF, RENDER]));
    expect(lines.filter((t) => /downscaled to \d+x\d+ to fit the context/.test(t))).toHaveLength(2);
    const urls = (plan.extra[0]?.content as Array<{ type: string; image_url?: { url: string } }>).flatMap((p) => (p.image_url ? [p.image_url.url] : []));
    expect(urls.every((url) => url.startsWith('data:image/jpeg;base64,'))).toBe(true);
  });

  it('when only one fits, names the dropped image and forbids re-requesting it (loop guard)', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const rows = views([REF, RENDER, REF]);
    const prepared = preparedFor(rows);
    const plan = await service(windowFor(prepared, 600)).prepare(ctx(rows, prepared));
    expect(shown(plan)).toEqual([REF]);
    const note = texts(plan).join('\n');
    expect(note).toContain(`Not shown now: "${RENDER}" (context budget)`);
    expect(note).toContain(`Do not call image_view for "${RENDER}" again in this turn`);
    expect(note).toContain(`"${REF}"`);
    expect(note).not.toContain('Call image_view again if you need it');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Dropped 1 tool image(s) over the context budget (session s, turn t1): ["${RENDER}"]`));
  });

  it('keeps a single image that fits at its original size with the history untouched', async () => {
    const rows = views([RENDER]);
    const prepared = preparedFor(rows);
    const plan = await service(200_000).prepare(ctx(rows, prepared));
    expect(texts(plan)).toEqual([expect.any(String), `Image: image_view (call "c0"): "${RENDER}"`, 'IMAGE']);
    expect((plan.extra[0]?.content as Array<{ image_url?: { url: string } }>)[2]?.image_url?.url).toBe(png1024);
    expect(plan.history).toBeUndefined();
  });
});
