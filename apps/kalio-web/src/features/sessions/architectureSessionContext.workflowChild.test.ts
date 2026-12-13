import { describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '@kalio/types';
import {
  isWorkflowChildRuntimeContext,
  resolveWorkflowHostSession,
  workflowComposerAccess,
} from './architectureSessionContext';

type Ctx = ChatSession['runtimeContext'];
const session = (id: string, runtimeContext?: Ctx, extra: Partial<ChatSession> = {}): ChatSession => ({
  id, personaId: 'default', title: id, createdAt: 0, updatedAt: 0, ...(runtimeContext ? { runtimeContext } : {}), ...extra,
});
const branch = (id: string, hostSessionId?: string) => session(id, {
  runtimeKind: 'agent-flow-branch', architectureSlotId: 'designer',
  architectureContext: { architectureRunId: 'r', schemaId: 'lab', ...(hostSessionId ? { hostSessionId } : {}) },
});

describe('isWorkflowChildRuntimeContext (FE copy, T-17 §12.1)', () => {
  it.each<[string, Ctx | undefined, boolean]>([
    ['no context', undefined, false],
    ['FE host context', { runtimeKind: 'chat', architectureContext: { schemaId: 'lab', schemaName: 'Lab', displayLabel: 'Lab' } }, false],
    ['branch', { runtimeKind: 'agent-flow-branch' }, true],
    ['root', { runtimeKind: 'agent-flow-root' }, true],
    ['subagent with inherited workflow fields', { runtimeKind: 'subagent', architectureSlotId: 'x', architectureContext: { architectureRunId: 'r' } }, false],
    ['cli-agent', { runtimeKind: 'cli-agent' }, false],
    ['legacy: only architectureSlotId', { architectureSlotId: 'frontend' } as Ctx, true],
    ['legacy: only sessionSurface', { architectureContext: { sessionSurface: 'conversation-branch' } } as Ctx, true],
    ['legacy host envelope', { architectureContext: { sessionSurface: 'host-envelope' } } as Ctx, false],
  ])('%s → %s', (_label, context, expected) => {
    expect(isWorkflowChildRuntimeContext(context)).toBe(expected);
  });
});

describe('workflowComposerAccess', () => {
  it('classifies host, child and an unloaded record', () => {
    const sessions = [session('host', { runtimeKind: 'chat' }), branch('child', 'host')];
    expect(workflowComposerAccess('host', sessions)).toBe('host');
    expect(workflowComposerAccess('child', sessions)).toBe('child');
    expect(workflowComposerAccess('missing', sessions)).toBe('unknown');
    expect(workflowComposerAccess(null, sessions)).toBe('host');
  });
});

describe('resolveWorkflowHostSession (≤3 hops)', () => {
  const lookupOf = (sessions: ChatSession[]) => vi.fn(async (id: string) => sessions.find((item) => item.id === id) ?? null);

  it('1 hop: the branch host', async () => {
    const host = session('host', { runtimeKind: 'chat' });
    await expect(resolveWorkflowHostSession(branch('b', 'host'), lookupOf([host]))).resolves.toBe(host);
  });
  it('2 hops: a nested run hosted by a branch', async () => {
    const host = session('host', { runtimeKind: 'chat' });
    await expect(resolveWorkflowHostSession(branch('b2', 'b1'), lookupOf([branch('b1', 'host'), host]))).resolves.toBe(host);
  });
  it('falls back to parentSessionId when hostSessionId is absent', async () => {
    const host = session('host', { runtimeKind: 'chat' });
    const child = session('c', { runtimeKind: 'agent-flow-root' }, { parentSessionId: 'host' });
    await expect(resolveWorkflowHostSession(child, lookupOf([host]))).resolves.toBe(host);
  });
  it('cycle, missing target, no host id and more than 3 hops → null', async () => {
    await expect(resolveWorkflowHostSession(branch('a', 'b'), lookupOf([branch('b', 'a')]))).resolves.toBeNull();
    await expect(resolveWorkflowHostSession(branch('a', 'gone'), lookupOf([]))).resolves.toBeNull();
    await expect(resolveWorkflowHostSession(branch('a'), lookupOf([]))).resolves.toBeNull();
    const deep = [branch('b1', 'b2'), branch('b2', 'b3'), branch('b3', 'host'), session('host', { runtimeKind: 'chat' })];
    await expect(resolveWorkflowHostSession(branch('b0', 'b1'), lookupOf(deep))).resolves.toBeNull();
  });
});
