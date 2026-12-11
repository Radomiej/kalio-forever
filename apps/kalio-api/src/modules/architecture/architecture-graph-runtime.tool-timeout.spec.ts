import type { ArchitectureExecutionEvent, ArchitectureRun, ArchitectureSchema } from '@kalio/types';
import { describe, expect, it, vi } from 'vitest';
import { createWorkflowError } from '../../common/utils/workflow-error.util';
import type { SubagentRuntimePort } from '../tool/subagent-runtime.port';
import { ArchitectureRoleExecutorService } from './architecture-role-executor';
import { createArchitectureGraphEvents } from './architecture-graph-runtime';
import { buildArchitectureGraphProjection } from './architecture-graph-projection';
import { ArchitectureGraphContext } from './architecture-graph-runtime.context';
import { toolExecutorTimeoutDecision } from './architecture-graph-recoverable-error.utils';
import { hasSuccessfulMutationEvidence } from './architecture-graph-finalization.utils';

const schema: ArchitectureSchema = {
  id: 'timeout-verification', name: 'Timeout verification', description: 'Verify retained work', version: '1',
  roleSlots: ['implementer', 'verifier'].map(id => ({
    id, label: id, description: id, slotType: 'tool_executor', defaultPersonaId: id,
    allowedPersonaTags: [], required: true, canOverrideAtRunStart: true,
  })),
  nodes: [
    { id: 'work', label: 'Work', kind: 'role', roleSlotId: 'implementer' },
    { id: 'verify', label: 'Verify', kind: 'role', roleSlotId: 'verifier' },
  ],
  edges: [{ id: 'work-verify', fromNodeId: 'work', toNodeId: 'verify' }],
  routerPolicy: { mode: 'evidence_first', mustAddressCriticFindings: true, canReturnNeedsMoreResearch: true },
  contextPolicy: { includeUserTask: true, includeProjectMemory: false, includeBrowserSession: false, includePriorDecisions: false },
  memoryPolicy: { persistFinalArtifact: true, persistRouterDecision: true }, outputArtifactSchema: 'markdown',
};

function run(graph = schema): ArchitectureRun {
  return {
    id: 'timeout-run', schemaId: graph.id, prompt: 'Write and verify test', executionMode: 'subagent_execution',
    status: 'running', createdAt: 1, updatedAt: 1,
    branchSessionIds: Object.fromEntries(graph.roleSlots.map(slot => [slot.id, `branch-${slot.id}`])),
  };
}

function fixture(options: { code?: 'SUBAGENT_TIMEOUT' | 'LLM_TIMEOUT' | 'TIMEOUT'; tool?: string; status?: string;
  noResult?: boolean; noActivity?: boolean; retryable?: boolean; initialEmpty?: boolean } = {}) {
  const events: ArchitectureExecutionEvent[] = [];
  const calls: string[] = [];
  let emptyReturned = false;
  const runtime: SubagentRuntimePort = {
    runSubagent: vi.fn(async request => {
      const role = request.auditContext?.roleSlotId;
      calls.push(String(role));
      if (role === 'implementer' && options.initialEmpty && !emptyReturned) {
        emptyReturned = true;
        return { result: 'Already done', taskId: 'task-empty', childSessionId: request.childSessionId!, parentSessionId: 'root',
          vfsMode: 'shared' as const, vfsSessionId: 'root', copiedFiles: [], durationMs: 1, status: 'completed' as const };
      }
      const toolName = role === 'implementer' ? options.tool ?? 'fs_write' : 'fs_read';
      if (!options.noActivity || role !== 'implementer') request.emit?.('tool:start', {
        callId: `call-${role}`, toolName, args: { path: 'harness/tests/parse.test.mjs' },
        sessionId: request.childSessionId, agentRun: undefined as never });
      if ((!options.noResult && !options.noActivity) || role !== 'implementer') {
        request.emit?.('tool:result', { callId: `call-${role}`, toolName, sessionId: request.childSessionId,
          status: role === 'implementer' ? options.status ?? 'success' : 'success' } as never);
      }
      if (role === 'implementer') {
        if (options.code === 'LLM_TIMEOUT') throw Object.assign(new Error('DEVIN_ACP_IDLE_TIMEOUT'), { code: 'LLM_TIMEOUT' });
        if (options.code === 'TIMEOUT') throw createWorkflowError('TIMEOUT', 'Devin idle timeout', {
          source: 'llm-provider', retryable: options.retryable ?? true });
        throw createWorkflowError('SUBAGENT_TIMEOUT', 'Sub-agent timed out after 300000ms without progress', {
          source: 'subagent-runtime', retryable: options.retryable });
      }
      return { result: 'Read verified', taskId: 'task-verify', childSessionId: request.childSessionId!, parentSessionId: 'root',
        vfsMode: 'shared' as const, vfsSessionId: 'root', copiedFiles: [], durationMs: 1, status: 'completed' as const };
    }),
  };
  const service = new ArchitectureRoleExecutorService(runtime);
  const incoming = vi.fn<(events: ArchitectureExecutionEvent[] | undefined) => void>();
  return { events, calls, incoming, runtime,
    start: (graph = schema) => createArchitectureGraphEvents({ schema: graph, run: run(graph), now: 1,
      personaForSlot: slot => slot.id,
      roleExecutor: { execute: async input => {
        if (input.slot.id === 'verifier') incoming(input.incomingEvents);
        return service.execute(input);
      } },
      onEvent: event => { events.push(event); },
    }),
  };
}

describe('partial mutation timeout verification recovery', () => {
  it.each(['SUBAGENT_TIMEOUT', 'LLM_TIMEOUT'] as const)('uses the corrected turn result when that turn writes then hits %s', async code => {
    const test = fixture({ code, initialEmpty: true });
    const events = await test.start();
    expect(test.calls).toEqual(['implementer', 'implementer', 'verifier']);
    expect(events.some(event => event.type === 'node_completed' && event.nodeId === 'work')).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: 'participant_output', nodeId: 'work',
      action: 'participant_incomplete', errorCode: code === 'LLM_TIMEOUT' ? 'TIMEOUT' : code,
      route: expect.objectContaining({ selectedNodeIds: ['verify'] }),
      data: expect.objectContaining({ runtimeGuard: 'tool_timeout_recovery', timeoutRecoveryAttempt: 1,
        timeoutRecoveryVisit: 1, toolEvidence: expect.objectContaining({ successfulToolNames: ['fs_write'] }) }),
    }));
    expect(test.incoming).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ nodeId: 'work', data: expect.objectContaining({ runtimeGuard: 'tool_timeout_recovery' }) }),
    ]));
  });

  it.each(['SUBAGENT_TIMEOUT', 'LLM_TIMEOUT'] as const)('hands %s worktree evidence to verifier without completing the implementer', async code => {
    const test = fixture({ code });
    const events = await test.start();
    expect(test.calls).toEqual(['implementer', 'verifier']);
    expect(events.some(event => event.type === 'node_failed')).toBe(false);
    expect(events.filter(event => event.nodeId === 'work' && event.type === 'node_completed')).toHaveLength(0);
    const partial = events.find(event => event.nodeId === 'work' && event.type === 'participant_output');
    expect(partial).toMatchObject({
      action: 'participant_incomplete', errorCode: code === 'LLM_TIMEOUT' ? 'TIMEOUT' : code,
      route: { source: 'runtime_fallback', selectedNodeIds: ['verify'] },
      data: { runtimeGuard: 'tool_timeout_recovery', timeoutRecoveryAttempt: 1, timeoutRecoveryVisit: 1,
        incompleteReason: expect.any(String), toolEvidence: {
          successfulToolNames: ['fs_write'], targetPaths: ['harness/tests/parse.test.mjs'], toolResultCount: 1,
        } },
    });
    expect(test.incoming).toHaveBeenCalledWith(expect.arrayContaining([partial]));
    const rebuilt = buildArchitectureGraphProjection('timeout-run', schema, JSON.parse(JSON.stringify(events)) as ArchitectureExecutionEvent[], 'completed');
    expect(rebuilt.nodes.find(node => node.id === 'work')).toMatchObject({ status: 'failed', incompleteReason: expect.any(String) });
    expect(rebuilt.nodes.find(node => node.id === 'verify')).toMatchObject({ status: 'completed' });
    const restored = new ArchitectureGraphContext({ schema, run: run(), now: 1, priorEvents: events,
      roleExecutor: { execute: vi.fn() }, personaForSlot: slot => slot.id });
    restored.seedPriorEvents();
    expect(restored.visitCount('work')).toBe(1);
    expect(restored.visitCount('verify')).toBe(1);
  });

  it.each(['LLM_TIMEOUT', 'TIMEOUT'] as const)('fails %s without tool results after the existing pre-activity retry', async code => {
    const test = fixture({ code, noActivity: true });
    await expect(test.start()).rejects.toMatchObject({ code });
    expect(test.calls).toEqual(['implementer', 'implementer']);
    expect(test.incoming).not.toHaveBeenCalled();
    expect(test.events.some(event => event.data?.runtimeGuard === 'tool_timeout_recovery')).toBe(false);
    expect(test.events).toContainEqual(expect.objectContaining({ type: 'node_failed', nodeId: 'work', errorCode: 'TIMEOUT' }));
  });

  it.each(['SUBAGENT_TIMEOUT', 'TIMEOUT'] as const)('does not recover explicitly nonretryable %s even with successful writes', async code => {
    const test = fixture({ code, retryable: false });
    await expect(test.start()).rejects.toMatchObject({ code });
    expect(test.calls).toEqual(['implementer']);
    expect(test.incoming).not.toHaveBeenCalled();
  });

  it.each([
    { tool: 'fs_read' }, { tool: 'terminal_spawn' }, { status: 'error' }, { status: 'running' }, { noResult: true }, { noActivity: true },
  ])('fails without successful mutating evidence: %j', async options => {
    const test = fixture(options);
    await expect(test.start()).rejects.toMatchObject({ code: 'SUBAGENT_TIMEOUT' });
    expect(test.calls).toEqual(['implementer']);
    expect(test.events).toContainEqual(expect.objectContaining({ type: 'node_failed', nodeId: 'work' }));
    expect(test.incoming).not.toHaveBeenCalled();
  });

  it('refuses to bypass verification by advancing straight to an artifact', async () => {
    const graph: ArchitectureSchema = { ...schema,
      nodes: [schema.nodes[0]!, { id: 'final', label: 'Final', kind: 'artifact' }],
      edges: [{ id: 'work-final', fromNodeId: 'work', toNodeId: 'final' }],
    };
    const test = fixture();
    await expect(test.start(graph)).rejects.toMatchObject({ code: 'SUBAGENT_TIMEOUT' });
    expect(test.events.some(event => event.type === 'final_artifact')).toBe(false);
  });

  it('recovers once per visit and still enforces the graph visit limit on a verification loop', async () => {
    const graph: ArchitectureSchema = { ...schema, edges: [...schema.edges,
      { id: 'verify-work', fromNodeId: 'verify', toNodeId: 'work' }],
    };
    const test = fixture();
    await test.start(graph);
    expect(test.events.at(-1)).toMatchObject({ type: 'router_decision', reasonCode: 'max_node_visits' });
    const recovered = test.events.filter(event => event.data?.runtimeGuard === 'tool_timeout_recovery');
    expect(recovered).toHaveLength(4);
    expect(recovered.map(event => event.data?.timeoutRecoveryVisit)).toEqual([1, 2, 3, 4]);
    expect(recovered.every(event => event.data?.timeoutRecoveryAttempt === 1)).toBe(true);
    expect(test.calls).toEqual(Array.from({ length: 4 }, () => ['implementer', 'verifier']).flat());
  });

  it('refuses a second recovery in the same visit and does not apply the tool recovery to other roles', () => {
    const input = { schema, node: schema.nodes[0]!, slot: schema.roleSlots[0]!,
      data: { errorCode: 'SUBAGENT_TIMEOUT', failure: { retryable: true },
        toolEvidence: { toolResultCount: 1, successfulToolNames: ['fs_write'] } },
      defaultNodeId: 'verify', events: [] as ArchitectureExecutionEvent[], visit: 1,
    };
    expect(toolExecutorTimeoutDecision(input)?.verificationNodeId).toBe('verify');
    const prior: ArchitectureExecutionEvent = { id: 'recovered', runId: 'timeout-run', sequence: 1, createdAt: 1,
      nodeId: 'work', type: 'participant_output', message: 'Partial',
      data: { runtimeGuard: 'tool_timeout_recovery', timeoutRecoveryVisit: 1 } };
    expect(toolExecutorTimeoutDecision({ ...input, events: [prior] })?.verificationNodeId).toBeUndefined();
    expect(toolExecutorTimeoutDecision({ ...input, slot: { ...input.slot, id: 'analyst', slotType: 'participant' } })).toBeUndefined();
  });

  it.each([
    { childCliSessions: [] }, { childCliSessions: [{}] }, { childCliSessions: [{ status: 'running' }] },
    { childCliSessions: [{ status: 'failed' }] }, { childCliSessions: [{ status: 'completed' }] },
  ])(
    'requires completed CLI child proof for delegated mutation recovery (%j)', ({ childCliSessions }) => {
      expect(hasSuccessfulMutationEvidence({ toolEvidence: {
        toolResultCount: 1, successfulToolNames: ['spawn_cli_agent'], targetPaths: ['src/main.ts'], childCliSessions,
      } })).toBe(childCliSessions.length > 0 && childCliSessions.every(child => 'status' in child && child.status === 'completed'));
    },
  );
});
