import type { ArchitectureExecutionEvent, ArchitectureRun } from '@kalio/types';
import { describe, expect, it, vi } from 'vitest';
import type { RunSubagentRequest, SubagentRuntimePort } from '../tool/subagent-runtime.port';
import { createArchitectureGraphEvents } from './architecture-graph-runtime';
import { ArchitectureRoleExecutorService, type ArchitectureRoleExecutor } from './architecture-role-executor';
import { GOAL_MASTER_DELIVERY_LOOP as schema } from './architecture-seed-schemas.goal-master';

// DEV vk0IpVDTPLPrjFKmbFj5R, sequence 168: Codex returned this as text, not structuredOutput.
function codexDecision(confidence: number | string = '98%'): string {
  return JSON.stringify({ routerOutput: {
    selectedStrategy: 'accept_verified_test_only_change',
    mergedDecision: 'All requested test-only work is complete and verified; route to final-artifact.',
    acceptedInputs: [
      'Source read: E:/Projekty/cargos_ent-spec/harness/guard-census.mjs; exported behavior was used without modifying it.',
      'Exactly one requested file exists: E:/Projekty/cargos_ent-spec/harness/tests/guard-census.test.mjs.',
      'The test imports node:test, node:assert/strict, and ../guard-census.mjs.',
      'Every causeClass branch and fallback is covered.',
      'compareRuns covers empty, unchanged, both status-change directions, duplicate identities, and population mismatches.',
      'Verifier evidence: node --test harness/tests/guard-census.test.mjs from project root passed 19 tests, 19 passed, 0 failed.',
      'Tester evidence confirms guard-census.mjs unchanged and only the requested test file added.',
    ],
    rejectedInputs: [],
    unresolvedConflicts: [],
    risks: ['[P3] An earlier implementer branch timed out, but subsequent verifier/tester evidence and direct file reads independently prove the artifact and test result.'],
    confidence,
    nextAction: 'route_to',
    targetNodeId: 'final-artifact',
    response: 'Accept. The required file, scope restrictions, branch coverage, and exact passing command output are visibly proven.',
  } }, null, 2);
}

function toolEvidence(request: RunSubagentRequest, toolName: string): void {
  request.emit?.('tool:start', { callId: 'tool-1', toolName, args: { path: 'harness/tests/guard-census.test.mjs' },
    sessionId: request.childSessionId!, agentRun: undefined as never });
  request.emit?.('tool:result', { callId: 'tool-1', toolName, data: { exitCode: 0 },
    status: 'success', sessionId: request.childSessionId! });
}

function fixture(confidence: number | string = '98%', verification: 'passed' | 'failed' | 'missing' = 'passed', judgeIncomplete = false) {
  const run: ArchitectureRun = {
    id: 'codex-routing', schemaId: schema.id, prompt: 'Add and verify guard-census unit tests.',
    executionMode: 'subagent_execution', rootSessionId: 'root',
    branchSessionIds: Object.fromEntries(schema.roleSlots.map(slot => [slot.id, `branch-${slot.id}`])),
    context: { requireGoalMasterLoopProof: true, maxArchitectureSteps: 16, maxVisitsPerNode: 2 },
    status: 'running', createdAt: 1, updatedAt: 1,
  };
  const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async request => {
    const slot = request.childSessionId?.replace('branch-', '');
    let result = 'Evidence collected.';
    let structuredOutput: unknown;
    if (slot === 'orchestrator') {
      structuredOutput = { nextAction: 'route_to', targetNodeId: 'implementer', response: 'Implement the tests.' };
    } else if (slot === 'goal_master') {
      result = codexDecision(confidence);
    } else if (slot === 'finalizer') {
      structuredOutput = { status: 'accepted', evidence: ['19 tests passed'], answer: 'Verified completion.' };
    } else if (slot === 'implementer') {
      toolEvidence(request, 'fs_write');
    } else if (verification !== 'missing') {
      toolEvidence(request, slot === 'verifier' ? 'fs_read' : 'terminal_output');
    }
    return { result, structuredOutput, reasonCode: slot === 'goal_master' && judgeIncomplete ? 'max_steps' : undefined,
      taskId: 'task', childSessionId: request.childSessionId!,
      parentSessionId: 'root', vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 1 };
  });
  const service = new ArchitectureRoleExecutorService({ runSubagent });
  const roleExecutor: ArchitectureRoleExecutor = { async execute(input) {
    const result = await service.execute(input);
    if (input.slot.id === 'tester' && verification !== 'missing') {
      result.data['evidence'] = [{ kind: 'BUILD_RESULT', status: verification, data: { exitCode: verification === 'passed' ? 0 : 1 } }];
    }
    return result;
  } };
  return { run, runSubagent, service, options: { schema, run, now: 1, roleExecutor, personaForSlot: () => 'luna' } };
}

describe('Codex Goal Master text routing', () => {
  it.each([0.99, 100, '98%', 'unknown'])('reaches final-artifact once with complete JSON and confidence %s', async confidence => {
    const { options } = fixture(confidence);
    const events = await createArchitectureGraphEvents(options);
    expect(events.filter(event => event.type === 'node_started').map(event => event.nodeId)).toEqual([
      'orchestrator', 'implementer', 'verifier', 'tester', 'goal-master', 'final-artifact',
    ]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'router_decision', nodeId: 'goal-master',
      route: expect.objectContaining({ source: 'agent', selectedNodeIds: ['final-artifact'] }),
      routerOutput: expect.objectContaining({ nextAction: 'route_to', targetNodeId: 'final-artifact', confidence: expect.any(Number) }),
    }));
    expect(events.filter(event => event.type === 'final_artifact')).toHaveLength(1);
  });

  it.each(['text', 'native'] as const)('replays SYdz rejection then acceptance on the second visit with %s JSON', async transport => {
    const { options, runSubagent } = fixture();
    let judgeVisits = 0;
    const original = runSubagent.getMockImplementation()!;
    runSubagent.mockImplementation(async request => {
      const result = await original(request);
      if (request.childSessionId !== 'branch-goal_master') return result;
      judgeVisits += 1;
      const response = judgeVisits === 1
        ? 'Use fixed date inputs and rerun the tests.'
        : 'Route to final-artifact. 12 tests passed with zero failures.';
      const output = { routerOutput: {
        selectedStrategy: judgeVisits === 1 ? 'route_to_implementer' : 'accept_and_route_to_final_artifact',
        mergedDecision: judgeVisits === 1 ? 'Reject the wall clock dependency.' : 'Accept. All requested criteria are satisfied.',
        acceptedInputs: ['Only the requested test file changed.', '12 tests passed with zero failures.'],
        rejectedInputs: [], unresolvedConflicts: judgeVisits === 1 ? ['Wall clock dependency.'] : [], risks: [],
        confidence: judgeVisits === 1 ? 0.98 : 100, nextAction: 'route_to',
        targetNodeId: judgeVisits === 1 ? 'implementer' : 'final-artifact', response,
      } };
      return { ...result, result: JSON.stringify(output), structuredOutput: transport === 'native' ? output.routerOutput : undefined };
    });
    const events = await createArchitectureGraphEvents(options);
    expect(events.filter(event => event.type === 'node_started').map(event => event.nodeId)).toEqual([
      'orchestrator', 'implementer', 'verifier', 'tester', 'goal-master',
      'implementer', 'verifier', 'tester', 'goal-master', 'final-artifact',
    ]);
    const decisions = events.filter(event => event.type === 'router_decision' && event.nodeId === 'goal-master');
    expect(decisions.map(event => event.route?.selectedNodeIds)).toEqual([['implementer'], ['final-artifact']]);
    for (const [index, event] of decisions.entries()) {
      const targetNodeId = index === 0 ? 'implementer' : 'final-artifact';
      expect(event.route).toMatchObject({ source: 'agent', nextNodeId: targetNodeId });
      expect(event.routerOutput).toMatchObject({ nextAction: 'route_to', targetNodeId, confidence: index === 0 ? 0.98 : 1 });
      expect(event.routerOutput?.acceptedInputs).toHaveLength(2);
      expect(event.data?.['routerOutput']).toEqual(event.routerOutput);
      expect(event.data?.['structuredOutput']).toEqual(event.routerOutput);
      expect(event.message).toContain('Accepted inputs: 2');
      expect(event.message).toContain(`Confidence: ${index === 0 ? 98 : 100}%`);
      expect(event.data?.['runtimeGuard']).toBeUndefined();
      expect(events.find(output => output.type === 'router_output' && output.sequence === event.sequence + 1)?.routerOutput)
        .toEqual(event.routerOutput);
    }
    expect(judgeVisits).toBe(2);
    expect(events.filter(event => event.type === 'final_artifact')).toHaveLength(1);
  });

  it('retains the verification guard despite the exact Codex acceptance claim', async () => {
    const { options } = fixture('98%', 'failed');
    const events = await createArchitectureGraphEvents(options);
    expect(events).toContainEqual(expect.objectContaining({ type: 'router_decision', nodeId: 'goal-master',
      route: expect.objectContaining({ source: 'runtime_fallback', selectedNodeIds: ['implementer'] }),
      data: expect.objectContaining({ runtimeGuard: expect.stringContaining('latest build attempt did not pass') }),
    }));
    expect(events.some(event => event.nodeId === 'final-artifact' && event.type === 'node_started')).toBe(false);
    expect(events.some(event => event.type === 'final_artifact')).toBe(false);
  });

  it('still requires real verifier tool evidence', async () => {
    const { options } = fixture('98%', 'missing');
    const events: ArchitectureExecutionEvent[] = [];
    await expect(createArchitectureGraphEvents({ ...options, onEvent: event => events.push(event) }))
      .rejects.toThrow('completed without required tool evidence');
    expect(events).toContainEqual(expect.objectContaining({ type: 'node_failed', nodeId: 'verifier', errorCode: 'CONTRACT_VIOLATION' }));
    expect(events.some(event => event.type === 'final_artifact')).toBe(false);
  });

  it('does not finalize an incomplete judge turn even when its text requests final-artifact', async () => {
    const { options } = fixture('98%', 'passed', true);
    const events = await createArchitectureGraphEvents(options);
    expect(events).toContainEqual(expect.objectContaining({ type: 'router_decision', nodeId: 'goal-master',
      route: expect.objectContaining({ source: 'runtime_fallback', selectedNodeIds: ['implementer'] }),
      data: expect.objectContaining({ incompleteReason: expect.stringContaining('exhausted its tool loop') }),
    }));
    expect(events.some(event => event.type === 'final_artifact')).toBe(false);
  });

  it('does not turn ordinary participant text into routing control data', async () => {
    const { service, run, runSubagent } = fixture();
    runSubagent.mockResolvedValueOnce({ result: codexDecision(), taskId: 'task', childSessionId: 'branch-tester',
      parentSessionId: 'root', vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 1 });
    const slot = schema.roleSlots.find(slot => slot.id === 'tester')!;
    const result = await service.execute({ schema, run, slot, node: schema.nodes.find(node => node.id === 'tester'),
      branchSessionId: 'branch-tester', personaId: 'luna', outgoingNodeIds: ['final-artifact'] });
    expect(result.data['routerOutput']).toBeUndefined();
    expect(result.data['route_to']).toBeUndefined();
  });

  it.each([
    ['native route', { nextAction: 'route_to', targetNodeId: 'implementer', response: 'Continue.' }, 'implementer'],
    ['invalid native output', {}, undefined],
    ['invalid text target', undefined, undefined],
  ] as const)('preserves %s validation and precedence', async (kind, structuredOutput, target) => {
    const { service, run, runSubagent } = fixture();
    runSubagent.mockResolvedValueOnce({ result: kind === 'invalid text target'
      ? codexDecision().replace('"targetNodeId": "final-artifact"', '"targetNodeId": "outside-graph"') : codexDecision(),
      structuredOutput, taskId: 'task', childSessionId: 'branch-goal_master', parentSessionId: 'root',
      vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 1 });
    const slot = schema.roleSlots.find(slot => slot.id === 'goal_master')!;
    const execution = service.execute({ schema, run, slot, node: schema.nodes.find(node => node.id === 'goal-master'),
      branchSessionId: 'branch-goal_master', personaId: 'luna', outgoingNodeIds: ['implementer', 'final-artifact'] });
    if (target) expect((await execution).data['route_to']).toMatchObject({ targetNodeId: target });
    else await expect(execution).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION' });
  });
});
