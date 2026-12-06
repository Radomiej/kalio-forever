import type { ArchitectureExecutionEvent, ArchitectureRun, ArchitectureSchema } from '@kalio/types';
import { describe, expect, it, vi } from 'vitest';
import { createWorkflowError } from '../../common/utils/workflow-error.util';
import type { SubagentRuntimePort } from '../tool/subagent-runtime.port';
import { ArchitectureRoleExecutorService } from './architecture-role-executor';
import { createArchitectureGraphEvents } from './architecture-graph-runtime';
import { GOAL_MASTER_DELIVERY_LOOP } from './architecture-seed-schemas.goal-master';

const schema: ArchitectureSchema = { ...GOAL_MASTER_DELIVERY_LOOP,
  roleSlots: GOAL_MASTER_DELIVERY_LOOP.roleSlots.filter(slot => slot.id === 'implementer'),
  nodes: [GOAL_MASTER_DELIVERY_LOOP.nodes.find(node => node.id === 'implementer')!,
    { id: 'artifact', kind: 'artifact', label: 'Artifact' }],
  edges: [{ id: 'done', fromNodeId: 'implementer', toNodeId: 'artifact' }],
};
const stall = (retryable = true) => createWorkflowError('SUBAGENT_TIMEOUT', 'Provider stalled', {
  source: 'devin-cli-acp-poisoned-session', retryable,
});
function fixture(errors: Error[], controller?: AbortController) {
  const events: ArchitectureExecutionEvent[] = [];
  const run: ArchitectureRun = { id: 'stall-run', schemaId: schema.id, prompt: 'Write artifact',
    rootSessionId: 'root', branchSessionIds: { implementer: 'branch' }, executionMode: 'subagent_execution',
    status: 'running', createdAt: 1, updatedAt: 1, context: { projectPath: 'C:/fixture/worktree' } };
  const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async request => {
    request.emit?.('tool:start', { callId: 'read', toolName: 'fs_read', args: {}, sessionId: 'branch' });
    request.emit?.('tool:result', { callId: 'read', toolName: 'fs_read', status: 'success', sessionId: 'branch' });
    const error = errors.shift();
    if (error) { controller?.abort(); throw error; }
    request.emit?.('tool:start', { callId: 'write', toolName: 'fs_write', args: {}, sessionId: 'branch' });
    request.emit?.('tool:result', { callId: 'write', toolName: 'fs_write', status: 'success', sessionId: 'branch' });
    return { result: 'Artifact written', taskId: 'task', childSessionId: 'branch', parentSessionId: 'root',
      vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 1 };
  });
  const options = { schema, run, now: 1, roleExecutor: new ArchitectureRoleExecutorService({ runSubagent }),
    signal: controller?.signal, personaForSlot: () => 'devin', onEvent: (event: ArchitectureExecutionEvent) => events.push(event) };
  return { options, events, runSubagent };
}

describe('architecture poisoned role recovery', () => {
  it('continues after one stalled turn, with the same branch/worktree and a recovery preface', async () => {
    const f = fixture([stall()]);
    await createArchitectureGraphEvents(f.options);
    expect(f.runSubagent).toHaveBeenCalledTimes(2);
    const first = f.runSubagent.mock.calls[0]![0];
    const retry = f.runSubagent.mock.calls[1]![0];
    expect(retry).toMatchObject({ childSessionId: first.childSessionId, parentSessionId: first.parentSessionId,
      vfsMode: 'shared', architectureContext: first.architectureContext });
    expect(retry.resumeTurnId).toBeUndefined();
    expect(retry.objective).toContain('previous attempt stalled');
    expect(retry.objective).toContain('git status');
    expect(retry.objective).toContain('git diff');
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'router_decision',
      data: expect.objectContaining({ event: 'role.retry', role: 'implementer', reason: 'SUBAGENT_TIMEOUT', attempt: 1 }) }));
    expect(f.events.some(event => event.type === 'final_artifact')).toBe(true);
    expect(f.events.some(event => event.type === 'node_failed')).toBe(false);
  });

  it('fails after two stalls without a third attempt', async () => {
    const f = fixture([stall(), stall()]);
    await expect(createArchitectureGraphEvents(f.options)).rejects.toMatchObject({ code: 'SUBAGENT_TIMEOUT' });
    expect(f.runSubagent).toHaveBeenCalledTimes(2);
    expect(f.events.filter(event => event.data?.event === 'role.retry')).toHaveLength(1);
    expect(f.events.some(event => event.type === 'final_artifact')).toBe(false);
  });

  it('does not retry after cancellation', async () => {
    const f = fixture([stall()], new AbortController());
    await createArchitectureGraphEvents(f.options);
    expect(f.runSubagent).toHaveBeenCalledOnce();
    expect(f.events.some(event => event.data?.event === 'role.retry')).toBe(false);
  });

  it('does not retry when cancellation arrives with the visible retry event', async () => {
    const f = fixture([stall()]); const controller = new AbortController();
    await createArchitectureGraphEvents({ ...f.options, signal: controller.signal, onEvent: event => {
      f.events.push(event);
      if (event.data?.event === 'role.retry') controller.abort();
    } });
    expect(f.runSubagent).toHaveBeenCalledOnce();
  });

  it('does not add the startup retry after a recovery attempt fails before tools', async () => {
    const f = fixture([]);
    f.runSubagent.mockImplementationOnce(async () => { throw stall(); })
      .mockImplementationOnce(async () => { throw createWorkflowError('TIMEOUT', 'Startup failed', {
        source: 'llm-provider', retryable: true,
      }); });
    await expect(createArchitectureGraphEvents(f.options)).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(f.runSubagent).toHaveBeenCalledTimes(2);
  });

  it.each([1, 2])('honors the durable retry marker for visit %s without consuming later iterations', async visit => {
    const f = fixture([stall()]);
    const priorEvents: ArchitectureExecutionEvent[] = [{ id: 'retry', runId: f.options.run.id, sequence: 1,
      type: 'router_decision', nodeId: 'implementer', roleSlotId: 'implementer', message: 'Retrying', createdAt: 1,
      data: { event: 'role.retry', role: 'implementer', reason: 'SUBAGENT_TIMEOUT', attempt: 1, retryVisit: 1 } }];
    const options = { ...f.options, priorEvents, resumeFrom: { reason: 'runtime_recovery' as const,
      pendingNodeIds: ['implementer'], visitCounts: { implementer: visit - 1 } } };
    if (visit === 1) {
      await expect(createArchitectureGraphEvents(options)).rejects.toMatchObject({ code: 'SUBAGENT_TIMEOUT' });
      expect(f.runSubagent).toHaveBeenCalledOnce();
    } else {
      await createArchitectureGraphEvents(options);
      expect(f.runSubagent).toHaveBeenCalledTimes(2);
      expect(f.events).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ event: 'role.retry', retryVisit: 2 }) }));
    }
  });

  it.each([stall(false), createWorkflowError('CONTRACT_VIOLATION', 'Rejected', { retryable: true }),
    createWorkflowError('PROVIDER_UNAUTHORIZED', 'Denied', { retryable: false })])('does not retry excluded errors: %s', async error => {
    const f = fixture([error]);
    await expect(createArchitectureGraphEvents(f.options)).rejects.toBeDefined();
    expect(f.runSubagent).toHaveBeenCalledOnce();
    expect(f.events.some(event => event.data?.event === 'role.retry')).toBe(false);
  });
});
