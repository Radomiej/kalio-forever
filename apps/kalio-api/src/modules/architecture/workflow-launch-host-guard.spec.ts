import { BadRequestException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { assertLaunchHostIsNotWorkflowChild } from './workflow-launch-host-guard';

const child = { runtimeContext: { runtimeKind: 'agent-flow-branch' } };
const host = { runtimeContext: { runtimeKind: 'chat', architectureContext: { schemaId: 'lab' } } };
const sessions = (byId: Record<string, unknown>) => ({ get: vi.fn(async (id: string): Promise<never> => {
  const value = byId[id];
  if (value instanceof Error) throw value;
  if (!value) throw new NotFoundException(id);
  return value as never;
}) });

describe('assertLaunchHostIsNotWorkflowChild (T-17 §12.2 gaps 3/4, judge condition 5)', () => {
  it.each([
    ['host = child, parent = host', { hostSessionId: 'c', parentSessionId: 'h' }],
    ['host = host, parent = child', { hostSessionId: 'h', parentSessionId: 'c' }],
    ['only parent = child (runtime host fallback)', { parentSessionId: 'c' }],
    ['a forged parentToolCallId changes nothing', { hostSessionId: 'c', parentSessionId: 'c', parentToolCallId: 'call-1' }],
  ])('rejects %s', async (_label, context) => {
    await expect(assertLaunchHostIsNotWorkflowChild(sessions({ c: child, h: host }), context)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an extra id (agent-flow dto.parentSessionId) that is a child, also with a string context', async () => {
    await expect(assertLaunchHostIsNotWorkflowChild(sessions({ c: child }), 'free-text context', ['c'])).rejects.toThrow('WORKFLOW_CHILD_READ_ONLY');
  });

  it.each([
    ['a host chat', { hostSessionId: 'h', parentSessionId: 'h' }],
    ['the synthetic architect-ui host (unknown id)', { parentSessionId: 'architect-ui' }],
    ['no context', undefined],
    ['history pointing at a child (read-only source, allowed)', { hostSessionId: 'h', historySessionId: 'c', hydrateFromSessionId: 'c' }],
  ])('allows %s', async (_label, context) => {
    await expect(assertLaunchHostIsNotWorkflowChild(sessions({ c: child, h: host }), context)).resolves.toBeUndefined();
  });

  it('propagates a non-404 lookup failure', async () => {
    const failure = new InternalServerErrorException('db down');
    await expect(assertLaunchHostIsNotWorkflowChild(sessions({ x: failure }), { hostSessionId: 'x' })).rejects.toBe(failure);
  });
});
