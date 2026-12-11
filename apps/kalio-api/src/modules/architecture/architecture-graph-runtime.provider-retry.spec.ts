import type { ArchitectureExecutionEvent, ArchitectureRun, ArchitectureSchema } from '@kalio/types';
import { describe, expect, it, vi } from 'vitest';
import type { RunSubagentRequest, RunSubagentResult, SubagentRuntimePort } from '../tool/subagent-runtime.port';
import { createWorkflowError } from '../../common/utils/workflow-error.util';
import { ArchitectureRoleExecutorService, type ArchitectureRoleExecutor } from './architecture-role-executor';
import { createArchitectureGraphEvents } from './architecture-graph-runtime';
import { buildArchitectureGraphProjection } from './architecture-graph-projection';

const schema: ArchitectureSchema = {
  id: 'provider-retry', name: 'Provider Retry', description: 'Bounded implementer retry', version: '1',
  roleSlots: [{ id: 'implementer', label: 'Implementer', description: 'Write the artifact', slotType: 'tool_executor',
    defaultPersonaId: 'devin', allowedPersonaTags: [], required: true, canOverrideAtRunStart: true }],
  nodes: [{ id: 'implementer', label: 'Implementer', kind: 'role', roleSlotId: 'implementer' },
    { id: 'artifact', label: 'Artifact', kind: 'artifact' }],
  edges: [{ id: 'done', fromNodeId: 'implementer', toNodeId: 'artifact' }],
  routerPolicy: { mode: 'evidence_first', mustAddressCriticFindings: true, canReturnNeedsMoreResearch: true },
  contextPolicy: { includeUserTask: true, includeProjectMemory: false, includeBrowserSession: false, includePriorDecisions: false },
  memoryPolicy: { persistFinalArtifact: true, persistRouterDecision: true }, outputArtifactSchema: 'fixture',
};
const run: ArchitectureRun = {
  id: 'provider-retry-run', schemaId: schema.id, prompt: 'Write the required test file', executionMode: 'subagent_execution',
  rootSessionId: 'root', branchSessionIds: { implementer: 'branch-implementer' }, status: 'running', createdAt: 1, updatedAt: 1,
};
const timeoutMessage = 'DEVIN_ACP_SESSION_NEW_TIMEOUT: Devin did not create an ACP session within 60s; '
  + 'the Devin process was restarted. Send a follow-up message to retry.';
const timeout = () => Object.assign(new Error(timeoutMessage), { code: 'LLM_TIMEOUT' });

function completed(request: RunSubagentRequest): RunSubagentResult {
  request.emit?.('tool:start', { callId: 'write', toolName: 'fs_write', args: { path: 'test.mjs' },
    sessionId: 'branch-implementer', agentRun: undefined as never });
  request.emit?.('tool:result', { callId: 'write', toolName: 'fs_write', data: { path: 'test.mjs' },
    status: 'success', sessionId: 'branch-implementer' });
  return { result: 'Created test.mjs.', taskId: 'task', childSessionId: 'branch-implementer', parentSessionId: 'root',
    vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 1 };
}

function fixture(implementation: SubagentRuntimePort['runSubagent']) {
  const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(implementation);
  const events: ArchitectureExecutionEvent[] = [];
  const options = { schema, run, now: 1, roleExecutor: new ArchitectureRoleExecutorService({ runSubagent }),
    personaForSlot: () => 'devin', onEvent: (event: ArchitectureExecutionEvent) => events.push(event) };
  return { runSubagent, events, options };
}

describe('architecture provider failure retries', () => {
  it('retries the exact zero-tool Devin session timeout once on the same node and branch, then reaches the artifact', async () => {
    let attempts = 0;
    const f = fixture(async request => {
      if (++attempts === 1) {
        request.emit?.('chat:error', { sessionId: 'branch-implementer', code: 'LLM_TIMEOUT', hadContent: false, message: timeoutMessage });
        throw timeout();
      }
      return completed(request);
    });
    await createArchitectureGraphEvents(f.options);
    expect(f.runSubagent).toHaveBeenCalledTimes(2);
    expect(f.runSubagent.mock.calls.map(([request]) => request.childSessionId)).toEqual(['branch-implementer', 'branch-implementer']);
    expect(f.runSubagent.mock.calls[1]?.[0].objective).toBe(f.runSubagent.mock.calls[0]?.[0].objective);
    expect(f.events.filter(event => event.type === 'node_started' && event.nodeId === 'implementer')).toHaveLength(1);
    expect(f.events.some(event => event.type === 'node_failed')).toBe(false);
    expect(f.events.some(event => event.type === 'final_artifact')).toBe(true);
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'router_decision', nodeId: 'implementer',
      data: expect.objectContaining({ runtimeGuard: 'retryable_provider_failure', retryAttempt: 1 }) }));
    expect(buildArchitectureGraphProjection(run.id, schema, f.events, 'completed').nodes.find(node => node.id === 'implementer'))
      .toMatchObject({ status: 'completed', errorCode: undefined, failure: undefined });
  });

  it('fails with the original typed provider failure after the single retry is exhausted', async () => {
    const error = timeout();
    const f = fixture(async () => { throw error; });
    await expect(createArchitectureGraphEvents(f.options)).rejects.toBe(error);
    expect(f.runSubagent).toHaveBeenCalledTimes(2);
    expect(f.events.filter(event => event.type === 'node_failed')).toHaveLength(1);
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'node_failed', nodeId: 'implementer',
      failure: expect.objectContaining({ code: 'TIMEOUT', source: 'llm-provider', retryable: true }) }));
    expect(f.events.some(event => event.type === 'final_artifact')).toBe(false);
  });

  it.each([
    ['provider authorization', createWorkflowError('PROVIDER_UNAUTHORIZED', 'Denied', { source: 'llm-provider', retryable: false })],
    ['nonretryable provider timeout', createWorkflowError('TIMEOUT', 'No retry', { source: 'llm-provider', retryable: false })],
    ['non-provider timeout', createWorkflowError('TIMEOUT', 'Storage timeout', { source: 'storage', retryable: true })],
  ])('does not retry %s', async (_label, error) => {
    const f = fixture(async () => { throw error; });
    await expect(createArchitectureGraphEvents(f.options)).rejects.toBe(error);
    expect(f.runSubagent).toHaveBeenCalledOnce();
    expect(f.events.some(event => event.data?.runtimeGuard === 'retryable_provider_failure')).toBe(false);
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'node_failed', nodeId: 'implementer', errorCode: error.code }));
    expect(f.events.some(event => event.type === 'final_artifact' || event.nodeId === 'artifact')).toBe(false);
  });

  it.each(['tool:start', 'tool:result'] as const)('does not retry a provider failure after observed %s side effects', async event => {
    const f = fixture(async request => {
      if (event === 'tool:start') request.emit?.(event, { callId: 'write', toolName: 'fs_write', args: { path: 'test.mjs' },
        sessionId: 'branch-implementer', agentRun: undefined as never });
      else request.emit?.(event, { callId: 'write', toolName: 'fs_write', data: {}, status: 'success', sessionId: 'branch-implementer' });
      throw timeout();
    });
    await expect(createArchitectureGraphEvents(f.options)).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(f.runSubagent).toHaveBeenCalledOnce();
    expect(f.events.some(event => event.data?.runtimeGuard === 'retryable_provider_failure')).toBe(false);
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'node_failed', nodeId: 'implementer', errorCode: 'TIMEOUT' }));
    expect(f.events.some(event => event.type === 'final_artifact' || event.nodeId === 'artifact')).toBe(false);
  });

  it('suppresses retry when cancellation arrives with the failure', async () => {
    const controller = new AbortController();
    const f = fixture(async () => { controller.abort(); throw timeout(); });
    await createArchitectureGraphEvents({ ...f.options, signal: controller.signal });
    expect(f.runSubagent).toHaveBeenCalledOnce();
  });

  it('checks cancellation again after publishing the retry decision', async () => {
    const controller = new AbortController();
    const f = fixture(async () => { throw timeout(); });
    await createArchitectureGraphEvents({ ...f.options, signal: controller.signal, onEvent: event => {
      f.events.push(event);
      if (event.data?.runtimeGuard === 'retryable_provider_failure') controller.abort();
    } });
    expect(f.runSubagent).toHaveBeenCalledOnce();
  });

  it('does not replay a failed resumed child turn whose earlier side effects are unknown', async () => {
    const f = fixture(async () => { throw timeout(); });
    await expect(createArchitectureGraphEvents({ ...f.options, resumeFrom: {
      reason: 'runtime_recovery', pendingNodeIds: ['implementer'], waitingNodeId: 'implementer', visitCounts: {},
      waitIdentity: { requestId: 'pending', childSessionId: 'branch-implementer', childTurnId: 'existing-turn' },
    } })).rejects.toThrow(timeoutMessage);
    expect(f.runSubagent).toHaveBeenCalledOnce();
    expect(f.runSubagent.mock.calls[0]?.[0].resumeTurnId).toBe('existing-turn');
  });

  it('ignores tool calls from an earlier node visit when the new failing turn produced none', async () => {
    let attempts = 0;
    const f = fixture(async request => {
      if (++attempts === 1) throw timeout();
      return completed(request);
    });
    const priorEvents: ArchitectureExecutionEvent[] = [{ id: 'previous-write', runId: run.id, sequence: 1,
      type: 'tool_call', nodeId: 'implementer', roleSlotId: 'implementer', message: 'Previous write', createdAt: 1,
      data: { kind: 'branch_stream', event: 'tool:start', toolName: 'fs_write', callId: 'old-write' } }];
    await createArchitectureGraphEvents({ ...f.options, priorEvents, resumeFrom: {
      reason: 'runtime_recovery', pendingNodeIds: ['implementer'], visitCounts: { implementer: 1 },
    } });
    expect(f.runSubagent).toHaveBeenCalledTimes(2);
    expect(f.events.some(event => event.type === 'final_artifact')).toBe(true);
  });

  it('shares the existing corrective retry budget rather than starting a third turn for missing evidence', async () => {
    let calls = 0;
    const execute = vi.fn<ArchitectureRoleExecutor['execute']>(async () => {
      if (++calls === 1) throw timeout();
      return { message: 'Already done', data: {} };
    });
    await expect(createArchitectureGraphEvents({ schema, run, now: 1, roleExecutor: { execute }, personaForSlot: () => 'devin' }))
      .rejects.toThrow('completed without required tool evidence');
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('does not grant a provider retry after the evidence corrective turn already consumed the budget', async () => {
    const execute = vi.fn<ArchitectureRoleExecutor['execute']>(async ({ correction }) => {
      if (correction) throw timeout();
      return { message: 'Already done', data: {} };
    });
    await expect(createArchitectureGraphEvents({ schema, run, now: 1, roleExecutor: { execute }, personaForSlot: () => 'devin' }))
      .rejects.toThrow(timeoutMessage);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
