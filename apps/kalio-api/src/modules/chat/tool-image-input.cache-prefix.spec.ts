import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { ToolImageInputService } from './tool-image-input.service';

// T-77: provider prompt caches only reuse a request that is an exact prefix of the next one. The image message
// therefore stays where the image arrived instead of being re-appended at the end of every request.
const image = (path: string) => JSON.stringify({
  output_type: 'image', path, vfs_session_id: 'vfs', image_url: `/api/sessions/vfs/vfs/serve?path=${encodeURIComponent(path)}`,
});
type Step = { id: string; name: string; content: string };
function conversation(steps: Step[]): { raw: ChatMessage[]; prepared: ContextManagedLLMMessage[] } {
  const raw: ChatMessage[] = [{ id: 'u', sessionId: 's', role: 'user', content: 'build', createdAt: 0, turnId: 't1', promptMessageId: 'u' }];
  const prepared: ContextManagedLLMMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build' }];
  steps.forEach((step, i) => {
    raw.push({ id: `a${i}`, sessionId: 's', role: 'assistant', content: '', createdAt: 1 + 2 * i, turnId: 't1', toolCalls: [{ id: step.id, name: step.name, args: {} }] });
    raw.push({ id: `r${i}`, sessionId: 's', role: 'tool_result', content: step.content, createdAt: 2 + 2 * i, turnId: 't1', toolCallId: step.id });
    prepared.push({ role: 'assistant', content: '', toolCalls: [{ id: step.id, name: step.name, args: {} }] });
    prepared.push({ role: 'tool', content: `[result ${step.id}]`, toolCallId: step.id });
  });
  return { raw, prepared };
}
function service() {
  const hydrator = { hydrate: vi.fn(async (_vfs: string, refs: Array<{ path: string }>) => [{ type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(refs[0]!.path).toString('base64')}` } }]) };
  const credentials = { getToolImageInput: vi.fn(async () => ({ mode: 'auto', updatedAt: 0 })), getContextWindowSize: vi.fn(async () => 200_000) };
  return new ToolImageInputService(hydrator as never, credentials as never, { log: vi.fn() } as never);
}
async function request(steps: Step[]): Promise<ContextManagedLLMMessage[]> {
  const svc = service();
  const { raw, prepared } = conversation(steps);
  const plan = await svc.prepare({ rawMessages: raw, prepared, turnId: 't1', vfsSessionId: 'vfs', sessionId: 's', provider: 'openai', model: 'gpt-6.2-sol', toolMetas: [] });
  let sent: ContextManagedLLMMessage[] = [];
  await svc.send(plan, prepared, async (messages) => { sent = messages; }, { allowed: () => false, reset: vi.fn(), sessionId: 's' });
  return sent;
}

describe('tool image placement keeps the prompt cache prefix (T-77)', () => {
  const view: Step = { id: 'v1', name: 'image_view', content: image('renders/cat_v1/views.png') };
  const read: Step = { id: 'r1', name: 'vfs_read', content: JSON.stringify({ filePath: 'models/cat_v1.py', content: 'x' }) };
  const read2: Step = { id: 'r2', name: 'vfs_read', content: JSON.stringify({ filePath: 'facts.json', content: 'y' }) };

  it('a request after a non-image tool call starts with the previous request', async () => {
    const first = await request([view]);
    const second = await request([view, read]);
    const third = await request([view, read, read2]);
    expect(second.slice(0, first.length)).toEqual(first);
    expect(third.slice(0, second.length)).toEqual(second);
  });

  it('puts the images right after the tool result that returned the newest of them', async () => {
    const sent = await request([view, read]);
    const roles = sent.map((m) => (m.syntheticToolImages ? 'images' : m.role === 'tool' ? `tool:${m.toolCallId}` : m.role));
    expect(roles).toEqual(['system', 'user', 'assistant', 'tool:v1', 'images', 'assistant', 'tool:r1']);
  });

  it('adds a new image after its own result and leaves the earlier image where it was (D-79 pure append)', async () => {
    const second: Step = { id: 'v2', name: 'image_view', content: image('renders/cat_v2/views.png') };
    const before = await request([view, read]);
    const after = await request([view, read, second]);
    expect(after.slice(0, before.length)).toEqual(before);
    const roles = after.map((m) => (m.syntheticToolImages ? 'images' : m.role === 'tool' ? `tool:${m.toolCallId}` : m.role));
    expect(roles).toEqual(['system', 'user', 'assistant', 'tool:v1', 'images', 'assistant', 'tool:r1', 'assistant', 'tool:v2', 'images']);
  });
});
