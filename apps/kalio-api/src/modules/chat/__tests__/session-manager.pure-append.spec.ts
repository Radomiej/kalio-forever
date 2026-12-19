import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import { SessionManagerService } from '../session-manager.service';
import type { IMessageRepository } from '../interfaces/message-repository.interface';

// D-79: only the compaction module rewrites history. A newer blender_render must not rewrite the older one,
// so each request keeps the previous request as its exact prefix and the provider prompt cache keeps matching.
type Deps = ConstructorParameters<typeof SessionManagerService>;
function manager(rows: ChatMessage[]) {
  const repo = { loadHistory: async () => rows } as unknown as IMessageRepository;
  return new SessionManagerService(repo, {} as Deps[1],
    { getContextWindowSize: async () => 128_000 } as unknown as Deps[2],
    { getNonReplayableTurnIds: async () => new Set<string>() } as unknown as Deps[3]);
}
const render = (i: number, createdAt: number): ChatMessage[] => [
  { id: `a${i}`, sessionId: 's', role: 'assistant', content: '', turnId: 't', createdAt,
    toolCalls: [{ id: `c${i}`, name: 'blender_render', args: { name: `cat_v${i}`, code: `import bpy\n# version ${i}\n${'x = 1\n'.repeat(200)}` } }] },
  { id: `r${i}`, sessionId: 's', role: 'tool_result', toolCallId: `c${i}`, turnId: 't', createdAt: createdAt + 1,
    content: JSON.stringify({ ok: true, name: `cat_v${i}`, outDir: `renders/cat_v${i}`, facts: { mesh_objects: 12, total_triangles: 900 + i } }) },
];
const user: ChatMessage = { id: 'u', sessionId: 's', role: 'user', content: 'model the cat', turnId: 't', createdAt: 1 };
const load = async (rows: ChatMessage[]) => (await manager(rows).loadHistoryForLLM('s', { systemPrompt: 'sys', toolMetas: [], activeTurnId: 't' })).history;

describe('SessionManagerService history is append-only outside compaction (D-79)', () => {
  it('keeps an older blender_render call and result unchanged after a newer render', async () => {
    const one = await load([user, ...render(1, 2)]);
    const two = await load([user, ...render(1, 2), ...render(2, 4)]);
    expect(two.slice(0, one.length)).toEqual(one);
    const firstCall = two.find((m) => m.role === 'assistant' && m.toolCalls?.[0]?.id === 'c1');
    expect(String(firstCall?.toolCalls?.[0]?.args['code'])).toContain('# version 1');
  });
});
