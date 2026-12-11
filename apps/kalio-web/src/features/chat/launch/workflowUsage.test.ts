import { describe, expect, it } from 'vitest';
import type { ChatSession } from '@kalio/types';
import { countWorkflowUse, sortWorkflowOptionsByUse } from './workflowUsage';

const session = (id: string, schemaId?: string, extra: Partial<ChatSession> = {}): ChatSession => ({
  id, personaId: 'default', title: id, createdAt: 1, updatedAt: 1,
  ...(schemaId ? { runtimeContext: { runtimeKind: 'chat', architectureContext: { schemaId } } } : {}),
  ...extra,
}) as ChatSession;

describe('workflow usage', () => {
  it('counts host sessions per workflow and ignores child technical sessions and plain chats', () => {
    const counts = countWorkflowUse([
      session('a', 'wf-a'), session('b', 'wf-a'), session('c', 'wf-b'), session('d'),
      session('child', 'wf-a', { parentSessionId: 'a' }),
    ]);
    expect(counts).toEqual({ 'wf-a': 2, 'wf-b': 1 });
  });

  it('orders most used first, keeps current order for ties and for never-used options', () => {
    const options = [{ id: 'x' }, { id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'y' }];
    expect(sortWorkflowOptionsByUse(options, { b: 3, c: 3, a: 1 }).map((o) => o.id))
      .toEqual(['b', 'c', 'a', 'x', 'y']);
  });

  it('returns the original order without usage', () => {
    const options = [{ id: 'x' }, { id: 'a' }];
    expect(sortWorkflowOptionsByUse(options, {}).map((o) => o.id)).toEqual(['x', 'a']);
  });
});
