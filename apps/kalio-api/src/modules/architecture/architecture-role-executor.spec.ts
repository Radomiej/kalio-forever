import type { ArchitectureExecutionEvent, ArchitectureRoleSlot, ArchitectureRouterOutput, ArchitectureRun, ArchitectureSchema, ToolMeta } from '@kalio/types';
import { describe, expect, it, vi } from 'vitest';
import type { RunSubagentRequest, SubagentRuntimePort } from '../tool/subagent-runtime.port';
import { buildArchitectureSlotToolPolicy } from '../chat/architecture-slot-tool-policy';
import { ArchitectureRoleExecutorService } from './architecture-role-executor';
import { ArchitectureRegistryService } from './architecture-registry.service';
import { createGoalPacket, appendGoalSource } from './architecture-goal-source';
import { DevinStructuredOutput } from '../agent-runtime/devin-structured-output';
import { createWorkflowError, workflowFailureFromError } from '../../common/utils/workflow-error.util';
import { ArchitectureRoleObjective } from './architecture-role-objective';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AllowedPathsService } from '../allowed-paths/allowed-paths.service';
import type { VFSService } from '../vfs/vfs.service';
import { FsEditTool } from '../tool/tools/fs-edit.tool';
import { FsReadTool } from '../tool/tools/fs-read.tool';

it('bounds repeated QA visit context while retaining the latest report and handoff', () => {
  const schema = new ArchitectureRegistryService().findOne('game-development-2');
  const node = schema?.nodes?.find(row => row.id === 'loop-qa');
  const slot = schema?.roleSlots.find(row => row.id === node?.roleSlotId);
  if (!schema || !node || !slot) throw new Error('Expected Core Loop QA');
  const reports: ArchitectureExecutionEvent[] = Array.from({ length: 110 }, (_, sequence) => ({
    id: `qa-${sequence}`, runId: 'run', sequence, createdAt: sequence,
    type: 'participant_output', nodeId: 'input-qa',
    message: `QA visit ${sequence}: ${'Browser evidence. '.repeat(80)}`,
  }));
  const handoffs: ArchitectureExecutionEvent[] = reports.map(report => ({
    ...report, id: `handoff-${report.sequence}`, nodeId: 'release', type: 'router_output',
    data: { routerOutput: { mergedDecision: `Handoff ${report.sequence}`, targetNodeId: 'loop-qa', nextAction: 'route_to' } },
  }));
  const objective = new ArchitectureRoleObjective().buildObjective({
    schema, slot, node, run: { ...createRun('subagent_execution'), schemaId: schema.id, prompt: 'Verify Prestige.' },
    branchSessionId: 'loop-qa-branch', personaId: slot.defaultPersonaId, incomingEvents: [...reports, ...handoffs],
  });
  expect(objective.length).toBeLessThan(18_000);
  expect(objective).toContain('Task: Verify Prestige.');
  expect(objective).toContain('QA visit 109');
  expect(objective).toContain('Handoff 109');
  expect(objective).toContain('[event=qa-109, seq=109]');
  expect(objective).toContain('[event=handoff-109, seq=109]');
  expect(objective).not.toContain('QA visit 0:');
  expect(reports).toHaveLength(110);
});

describe('TASK56 invalid structured routing containment', () => {
  function fixture(slotId: 'orchestrator' | 'release_guard') {
    const schema = new ArchitectureRegistryService().findOne('coding_review');
    const slot = schema?.roleSlots.find((candidate) => candidate.id === slotId);
    const node = schema?.nodes?.find((candidate) => candidate.roleSlotId === slotId);
    if (!schema || !slot || !node) throw new Error('Expected Coding Review routing role');
    const input = { schema, slot, node, run: { ...createRun('subagent_execution'), schemaId: schema.id },
      branchSessionId: 'guard-branch', personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['implementer', 'finalizer'] };
    return { input };
  }

  function emitReads(request: RunSubagentRequest): void {
    for (let index = 0; index < 4; index++) {
      const callId = `read-${index}`;
      request.emit?.('tool:start', { callId, toolName: 'fs_read', args: { path: `file-${index}.ts` },
        sessionId: 'guard-branch', agentRun: undefined as never });
      request.emit?.('tool:result', { callId, toolName: 'fs_read', data: 'source evidence',
        status: 'success', sessionId: 'guard-branch' });
    }
  }

  it.each([
    ['orchestrator', 'not JSON'], ['release_guard', 'not JSON'],
    ['orchestrator', '{}'], ['release_guard', '{}'],
  ] as const)('rejects actual invalid final output from %s after reads (%s) without synthesizing a route', async (slotId, text) => {
    const { input } = fixture(slotId);
    let original: unknown;
    const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async request => {
      emitReads(request);
      if (!request.structuredOutput) throw new Error('Expected structured routing contract');
      const validator = new DevinStructuredOutput(request.structuredOutput);
      validator.onText(text);
      try { validator.result(); } catch (error) { original = error; throw error; }
      throw new Error('Expected invalid output');
    });
    const result = new ArchitectureRoleExecutorService({ runSubagent }).execute(input);
    await expect(result).rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
    await expect(result).rejects.toBe(original);
    expect(workflowFailureFromError(original)).toMatchObject({ code: 'CONTRACT_VIOLATION', retryable: false });
    expect(runSubagent).toHaveBeenCalledOnce();
  });

  it.each(['orchestrator', 'release_guard'] as const)('classifies invalid schema locally for %s while retaining original cause', async slotId => {
    const { input } = fixture(slotId);
    let original: unknown;
    const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async request => {
      emitReads(request);
      try { new DevinStructuredOutput({ name: 'invalid', schema: { type: 'invalid-type' }, strict: true }); }
      catch (error) { original = error; throw error; }
      throw new Error('Expected invalid schema');
    });
    const result = new ArchitectureRoleExecutorService({ runSubagent }).execute(input);
    await expect(result).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION', retryable: false,
      message: 'Devin structured output schema is invalid or unsupported.' });
    await expect(result).rejects.toHaveProperty('cause', original);
    expect(original).toHaveProperty('code', 'LLM_STRUCTURED_OUTPUT_SCHEMA_INVALID');
    expect(runSubagent).toHaveBeenCalledOnce();
  });

  it.each(['finalize', 'route_to', 'run_more_research'] as const)('preserves valid guard decision %s after reads', async nextAction => {
    const { input } = fixture('release_guard');
    const decision = { ...routeOutput('implementer', 'Return actual evidence'), nextAction,
      targetNodeId: nextAction === 'route_to' ? 'implementer' : null, response: 'Return actual evidence' };
    const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async request => {
      emitReads(request);
      if (!request.structuredOutput) throw new Error('Expected structured routing contract');
      const validator = new DevinStructuredOutput(request.structuredOutput);
      validator.onText(JSON.stringify(decision));
      return { result: 'Display-only prose', structuredOutput: validator.result(), taskId: 'task',
        childSessionId: 'guard-branch', parentSessionId: 'root-1', vfsMode: 'shared',
        vfsSessionId: 'root-1', copiedFiles: [], durationMs: 1 };
    });
    const result = await new ArchitectureRoleExecutorService({ runSubagent }).execute(input);
    expect(result.data.routerOutput).toMatchObject({ nextAction });
    if (nextAction === 'route_to') expect(result.data.route_to).toMatchObject({ targetNodeId: 'implementer' });
    else expect(result.data.route_to).toBeUndefined();
    expect(result.data.boundedToolLoopExhausted).toBe(false);
    expect(runSubagent).toHaveBeenCalledOnce();
  });

  it('keeps unrelated typed failure recovery and does not classify error prose as a routing contract', async () => {
    const { input } = fixture('orchestrator');
    const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async request => {
      emitReads(request);
      throw Object.assign(new Error('Devin final answer must be one complete JSON value.'), { code: 'LLM_TIMEOUT' });
    });
    const result = await new ArchitectureRoleExecutorService({ runSubagent }).execute(input);
    expect(result.data).toMatchObject({ errorCode: 'TIMEOUT', route_to: { targetNodeId: 'implementer' } });
  });
});

describe('RoleExecutor host goal proposal purpose', () => {
  const packet = () => createGoalPacket({ messageId: 'prompt', sessionId: 'host', turnId: 'turn', content: 'Build feature', createdAt: 1 });
  const output = { sourceVersion: 1, criteria: [{ text: 'Build feature', sourceQuotes: [{ messageId: 'prompt', quote: 'Build feature' }], supersedes: [] }] };
  function fixture(structuredOutput: unknown = output, status: 'completed' | 'failed' | 'cancelled' = 'completed') {
    const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async () => ({ result: 'Do not parse this prose', structuredOutput, status, taskId: 'task', childSessionId: 'branch', parentSessionId: 'root', vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 1 }));
    const service = new ArchitectureRoleExecutorService({ runSubagent });
    const schema = getSchema();
    const input = { schema, run: createRun('subagent_execution'), slot: schema.roleSlots[0]!, branchSessionId: 'branch', personaId: 'dev',
      node: { id: 'proposal', kind: 'role' as const, label: 'Proposal', toolOverride: { allowedToolNames: ['vfs_read', 'fs_list', 'vfs_write', 'terminal_spawn', 'run_subagent', 'spawn_cli_agent'] } },
      purpose: { kind: 'goal_proposal' as const, packet: packet() }, resumeChildTurnId: 'prior-turn' };
    return { service, runSubagent, input };
  }
  it('forwards host schema/read policy and replay turn; returns validated structured output intact', async () => {
    const { service, runSubagent, input } = fixture();
    const result = await service.execute(input);
    expect(result.structuredOutput).toEqual(output);
    expect(runSubagent).toHaveBeenCalledWith(expect.objectContaining({ resumeTurnId: 'prior-turn', childSessionId: 'branch', copyOutputs: false,
      auditContext: expect.objectContaining({ purpose: 'goal_proposal', goalSourceVersion: 1, goalSourceFingerprint: input.purpose.packet.sourceFingerprint }),
      slotPolicy: { allowedToolNames: ['vfs_read', 'fs_list'] }, autoApproveTools: [], structuredOutput: expect.objectContaining({ name: 'architecture_goal_proposal', strict: true }) }));
    expect(runSubagent.mock.calls[0]![0].objective).toContain('Build feature');
    expect(result.data['route_to']).toBeUndefined();
  });
  it.each([undefined, { status: 'accepted', answer: 'Prior implementation' }, { ...output, sourceVersion: 99 }])('rejects invalid ordinary replay output (%j)', async raw => {
    const { service, runSubagent, input } = fixture(raw);
    if (raw === undefined) runSubagent.mockResolvedValueOnce({ result: JSON.stringify(output), taskId: 'old', childSessionId: 'branch', parentSessionId: 'root', status: 'completed', vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 0 });
    await expect(service.execute(input)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION' });
  });
  it.each(['failed', 'cancelled'] as const)('rejects %s child status even with valid-looking output', async status => {
    const { service, input } = fixture(output, status);
    await expect(service.execute(input)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION' });
  });
  it('does not activate purpose from model/context and requires real runtime/execution mode', async () => {
    const { input } = fixture();
    await expect(new ArchitectureRoleExecutorService().execute(input)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION' });
    const f = fixture();
    f.input.run.executionMode = 'session_branches';
    await expect(f.service.execute(f.input)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION' });
    expect(f.runSubagent).not.toHaveBeenCalled();
    const legacy = fixture();
    legacy.input.run.context = { purpose: { kind: 'goal_proposal', packet: packet() } };
    const { purpose: _purpose, ...ordinary } = legacy.input;
    await legacy.service.execute(ordinary);
    expect(legacy.runSubagent.mock.calls[0]![0].structuredOutput).toBeUndefined();
  });
  it('snapshots the source and rejects packet changes during the asynchronous child call', async () => {
    const { service, input, runSubagent } = fixture();
    const base = runSubagent.getMockImplementation()!;
    runSubagent.mockImplementation(async request => {
      input.purpose.packet = appendGoalSource(input.purpose.packet, { ...input.purpose.packet.original, messageId: 'next', turnId: 'next-turn', content: 'Changed source' });
      return base(request);
    });
    await expect(service.execute(input)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION' });
  });
  it('does not accept journal replay from an older source version even with ordinary completed status', async () => {
    const { service, input } = fixture(output);
    input.purpose.packet = appendGoalSource(input.purpose.packet, { ...input.purpose.packet.original, messageId: 'next', turnId: 'next-turn', content: 'Add another requirement' });
    await expect(service.execute(input)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION' });
  });
  it('does not recover a proposal child failure into routing success after read evidence', async () => {
    const { service, input, runSubagent } = fixture();
    runSubagent.mockImplementation(async request => {
      request.emit?.('tool:start', { callId: 'read-before-failure', toolName: 'vfs_read', args: { path: 'evidence.txt' }, sessionId: 'branch', agentRun: undefined as never });
      throw new Error('provider secret canonical content');
    });
    await expect(service.execute(input)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION', message: 'Goal proposal worker failed.' });
  });
});

describe('RoleExecutor host receipt capability', () => {
  it('forwards the exact host object without serializing it into context or audit', async () => {
    const observer = { admit: vi.fn(), commit: vi.fn(), drain: vi.fn(), journalComplete: vi.fn(), toJSON: () => { throw new Error('capability serialized'); } };
    const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async () => ({ result: 'ok', taskId: 'task', childSessionId: 'branch', parentSessionId: 'root', vfsMode: 'shared', vfsSessionId: 'root', copiedFiles: [], durationMs: 1 }));
    const schema = getSchema();
    await new ArchitectureRoleExecutorService({ runSubagent }).execute({ schema, run: createRun('subagent_execution'), slot: schema.roleSlots[0]!, branchSessionId: 'branch', personaId: 'dev', hostRuntimeReceiptObserver: observer });
    const request = runSubagent.mock.calls[0]![0];
    expect(request.hostRuntimeReceiptObserver).toBe(observer);
    expect(JSON.stringify({ context: request.architectureContext, audit: request.auditContext, objective: request.objective })).not.toContain('hostRuntimeReceiptObserver');
  });

  it('propagates observed failures unchanged even after partial tool evidence', async () => {
    const observer = { admit: vi.fn(), commit: vi.fn(), drain: vi.fn(), journalComplete: vi.fn() };
    const failure = new Error('receipt admission rejected');
    const runSubagent = vi.fn<SubagentRuntimePort['runSubagent']>(async request => {
      request.emit?.('tool:start', { callId: 'read', toolName: 'vfs_read', args: {}, sessionId: 'branch', agentRun: undefined as never });
      throw failure;
    });
    const schema = getSchema();
    await expect(new ArchitectureRoleExecutorService({ runSubagent }).execute({ schema, run: createRun('subagent_execution'), slot: schema.roleSlots[0]!, branchSessionId: 'branch', personaId: 'dev', hostRuntimeReceiptObserver: observer })).rejects.toBe(failure);
  });
});

function slotToolNames(call: RunSubagentRequest | undefined): string[] {
  return call?.slotPolicy?.allowedToolNames ?? [];
}

function expectSlotPolicy(
  call: RunSubagentRequest | undefined,
  slot: ArchitectureRoleSlot,
  architectureContext?: Record<string, unknown>,
  incomingEvents?: ArchitectureExecutionEvent[],
): void {
  expect(call?.slotPolicy).toEqual(buildArchitectureSlotToolPolicy({
    slot,
    architectureContext,
    incomingEvents,
  }));
}

function routeOutput(targetNodeId: string, response: string): ArchitectureRouterOutput {
  return {
    selectedStrategy: targetNodeId,
    mergedDecision: response,
    acceptedInputs: [],
    rejectedInputs: [],
    unresolvedConflicts: [],
    risks: [],
    confidence: 0.82,
    nextAction: 'route_to',
    targetNodeId,
    response,
  };
}

function finalizeOutput(response: string): ArchitectureRouterOutput {
  return {
    selectedStrategy: 'final-artifact',
    mergedDecision: response,
    acceptedInputs: [],
    rejectedInputs: [],
    unresolvedConflicts: [],
    risks: [],
    confidence: 0.9,
    nextAction: 'finalize',
  };
}

describe('ArchitectureRoleExecutorService', () => {
  it.each(['STALE_FILE', 'NO_MATCH'])('lets an implementer reread and recover a real fs_edit after %s with CLI disabled', async (failure) => {
    const schema = getGoalMasterSchema();
    const slot = schema.roleSlots.find((candidate) => candidate.id === 'implementer');
    if (!slot) throw new Error('Expected implementer slot');
    const directory = mkdtempSync(join(tmpdir(), 'kalio-implementer-recovery-'));
    const file = join(directory, 'source.ts');
    const allowed = { isAllowed: async (path: string) => path === file } as unknown as AllowedPathsService;
    const vfs = { resolveFilesystemPath: async (_id: string, path: string) => ({ path }) } as unknown as VFSService;
    const edit = new FsEditTool(allowed, vfs);
    const read = new FsReadTool(allowed, vfs);
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request: RunSubagentRequest) => {
        const executeEdit = (args: Record<string, unknown>) => {
          expect(request.slotPolicy?.allowedToolNames).toContain('fs_edit');
          return edit.execute({ callId: 'edit', sessionId: 'branch', toolName: 'fs_edit', args: { path: file, ...args } });
        };
        await expect(executeEdit({ oldText: 'const value = 1;', newText: 'const value = 3;',
          ...(failure === 'STALE_FILE' ? { expectedSha256: createHash('sha256').update('const value = 1;\n').digest('hex') } : {}),
        })).rejects.toThrow(failure);
        expect(request.slotPolicy?.allowedToolNames).toContain('fs_read');
        expect(request.slotPolicy?.allowedToolNames).not.toContain('spawn_cli_agent');
        const fresh = await read.execute({ callId: 'reread', sessionId: 'branch', toolName: 'fs_read', args: { path: file } });
        await executeEdit({ oldText: fresh.content, newText: 'const value = 3;\n',
          expectedSha256: createHash('sha256').update(fresh.content).digest('hex') });
        return { result: 'Recovered edit', taskId: 'task', childSessionId: 'branch', parentSessionId: 'root-1',
          vfsMode: 'shared' as const, vfsSessionId: 'root-1', copiedFiles: [], durationMs: 1,
          toolEvidence: { toolCallCount: 3, toolResultCount: 3, toolNames: ['fs_edit', 'fs_read'],
            successfulToolNames: ['fs_read', 'fs_edit'], targetPaths: [file] } };
      }),
    };
    try {
      writeFileSync(file, 'const value = 2;\n');
      await new ArchitectureRoleExecutorService(subagentRuntime).execute({
        schema, slot, branchSessionId: 'branch', personaId: slot.defaultPersonaId,
        run: { ...createRun('subagent_execution'), context: { projectPath: directory, executionCwd: directory, architectureCliAgentsEnabled: false } },
        incomingEvents: [{ id: 'upstream', runId: 'run-1', sequence: 1, type: 'participant_output', message: 'Unrelated listing',
          createdAt: 1, data: { toolEvidence: { successfulToolNames: ['fs_list'] } } }],
      });
      expect(subagentRuntime.runSubagent).toHaveBeenCalledOnce();
      expect(readFileSync(file, 'utf8')).toBe('const value = 3;\n');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('prepares branch sessions without invoking live subagents by default', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const service = new ArchitectureRoleExecutorService();

    const result = await service.execute({
      schema,
      run: createRun('session_branches'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(result.message).toContain('Pragmatist branch prepared');
    expect(result.data).toMatchObject({
      branchSessionId: 'branch-1',
      personaId: 'dev',
      executionMode: 'session_branches',
    });
  });

  it('delegates explicit subagent execution mode to SubagentRuntimeService', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_spawn', description: 'Run terminal', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { priority: 'ship_mvp' },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(result.message).toBe('Subagent result');
    expect(result.data).toMatchObject({
      branchSessionId: 'branch-1',
      executionMode: 'subagent_execution',
      taskId: 'task-1',
      durationMs: 42,
    });
    expect(subagentRuntime.runSubagent).toHaveBeenCalledWith(expect.objectContaining({
      parentSessionId: 'root-1',
      parentToolCallId: 'architecture:run-1:pragmatist',
      childSessionId: 'branch-1',
      personaId: 'dev',
      maxIterations: 30,
      slotPolicy: expect.objectContaining({
        allowedToolNames: expect.arrayContaining(['vfs_list', 'vfs_read']),
      }),
      timeoutMs: 300_000,
      vfsMode: 'shared',
      copyOutputs: false,
    }));
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0]?.slotPolicy?.allowedToolNames).not.toContain('vfs_write');
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0]?.slotPolicy?.allowedToolNames).not.toContain('terminal_spawn');
    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expect(call?.objective).toContain('Architecture: Strategic Decision Council v0.1.0');
    expect(call?.objective).toContain('Slot: Pragmatist (participant)');
    expect(call?.objective).toContain('Task: Pick a strategy.');
    expect(call?.objective).toContain('Context: {"priority":"ship_mvp"}');
    expect(call?.objective).toContain('gather only the smallest evidence batch you need with read/list tools');
    expect(call?.objective).toContain('After any successful file read/list result, produce a final answer with exactly: Recommendation, Evidence, Risk, Next step.');
    expect(call?.objective).toContain('prefer a partial evidence-based conclusion over another read');
  });

  it('passes architecture model preferences to subagent runtime by slot level', async () => {
    const strategicSchema = getSchema();
    const participantSlot = strategicSchema.roleSlots.find((candidate) => candidate.slotType === 'participant');
    const routerSlot = strategicSchema.roleSlots.find((candidate) => candidate.slotType === 'router');
    const goalMasterSchema = getGoalMasterSchema();
    const toolSlot = goalMasterSchema.roleSlots.find((candidate) => candidate.slotType === 'tool_executor');
    if (!participantSlot || !routerSlot || !toolSlot) {
      throw new Error('Expected participant, router, and tool executor slots');
    }
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'done',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);
    const strategicRun: ArchitectureRun = {
      ...createRun('subagent_execution'),
      context: {
        workerModelPreference: 'mimo-v2.5',
        highLevelModelPreference: 'mimo-v2.5-pro',
        architectureModelBySlot: {
          [routerSlot.id]: 'mimo-v2.5-router-override',
        },
      },
    };
    const goalMasterRun: ArchitectureRun = {
      ...strategicRun,
      schemaId: 'goal-master-delivery-loop',
    };

    await service.execute({
      schema: strategicSchema,
      run: strategicRun,
      slot: participantSlot,
      branchSessionId: 'branch-participant',
      personaId: participantSlot.defaultPersonaId,
    });
    await service.execute({
      schema: goalMasterSchema,
      run: goalMasterRun,
      slot: toolSlot,
      branchSessionId: 'branch-tool',
      personaId: toolSlot.defaultPersonaId,
    });
    await service.execute({
      schema: strategicSchema,
      run: strategicRun,
      slot: routerSlot,
      branchSessionId: 'branch-router',
      personaId: routerSlot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].model).toBe('mimo-v2.5');
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[1]?.[0].model).toBe('mimo-v2.5');
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[2]?.[0].model).toBe('mimo-v2.5-router-override');
  });

  it('requests provider structured output for router and finalizer technical slots', async () => {
    const strategicSchema = getSchema();
    const routerSlot = strategicSchema.roleSlots.find((slot) => slot.slotType === 'router');
    const goalMasterSchema = getGoalMasterSchema();
    const finalizerSlot = goalMasterSchema.roleSlots.find((slot) => slot.slotType === 'finalizer');
    if (!routerSlot || !finalizerSlot) {
      throw new Error('Expected router and finalizer slots');
    }
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'structured contract result',
        taskId: 'task-structured',
        childSessionId: 'branch-structured',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema: strategicSchema,
      run: createRun('subagent_execution'),
      slot: routerSlot,
      branchSessionId: 'branch-router',
      personaId: routerSlot.defaultPersonaId,
    });
    await service.execute({
      schema: goalMasterSchema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { finalizer: 'branch-finalizer' },
      },
      slot: finalizerSlot,
      branchSessionId: 'branch-finalizer',
      personaId: finalizerSlot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].structuredOutput).toEqual(
      expect.objectContaining({ name: 'architecture_router_output', strict: true }),
    );
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[1]?.[0].structuredOutput).toEqual(
      expect.objectContaining({ name: 'architecture_final_artifact', strict: true }),
    );
  });

  it('turns exhausted architecture read loops into bounded evidence output', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', {
          callId: 'call-read',
          toolName: 'fs_read',
          args: { path: 'C:\\Projekty\\target\\src\\App.tsx' },
          sessionId: 'branch-1',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-read',
          toolName: 'fs_read',
          status: 'running',
          data: { path: 'src/App.tsx' },
        } as never);
        return {
          result: 'Sub-agent stopped after 2 tool iterations without producing a final answer. Last assistant text before stopping: Let me inspect one more file.',
          taskId: 'task-1',
          childSessionId: 'branch-1',
          parentSessionId: 'root-1',
          vfsMode: 'shared' as const,
          vfsSessionId: 'root-1',
          copiedFiles: [],
          durationMs: 42,
          reasonCode: 'max_steps' as const,
        };
      }),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { projectPath: 'C:\\Projekty\\target' },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(result.message).toContain('Pragmatist completed a bounded evidence pass.');
    expect(result.message).toContain('Recommendation: choose the lowest-risk improvement supported by the collected project evidence.');
    expect(result.message).toContain('Evidence: 1 tool result(s), successful=fs_read.');
    expect(result.message).toContain('Evidence paths: src/App.tsx.');
    expect(result.message).toContain('Risk: the slot did not produce a full narrative before the tool budget ended.');
    expect(result.message).toContain('Next step: pass this evidence to the router/finalizer;');
    expect(result.message).not.toContain('without producing a final answer');
    expect(result.data).toMatchObject({
      boundedToolLoopExhausted: true,
      rawSubagentResult: expect.stringContaining('without producing a final answer'),
      response: expect.stringContaining('bounded evidence pass'),
      toolEvidence: {
        toolCallCount: 1,
        toolResultCount: 1,
        toolNames: ['fs_read'],
        successfulToolNames: ['fs_read'],
        targetPaths: ['C:\\Projekty\\target\\src\\App.tsx'],
      },
    });
  });

  it('summarizes streamed host write and terminal build results as strong tool evidence', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', {
          callId: 'call-write',
          toolName: 'fs_write',
          args: { path: 'C:\\Projekty\\TurboProject2\\src\\runtime-proof.ts' },
          sessionId: 'branch-implementer',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-write',
          toolName: 'fs_write',
          status: 'success',
          data: { path: 'C:\\Projekty\\TurboProject2\\src\\runtime-proof.ts' },
        } as never);
        request.emit?.('tool:start', {
          callId: 'call-build',
          toolName: 'terminal_spawn',
          args: { command: 'npm.cmd', args: ['run', 'build'], cwd: 'C:\\Projekty\\TurboProject2' },
          sessionId: 'branch-implementer',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-build',
          toolName: 'terminal_spawn',
          status: 'success',
          data: { id: 'term-build' },
        } as never);
        request.emit?.('tool:start', {
          callId: 'call-build-output',
          toolName: 'terminal_output',
          args: { id: 'term-build' },
          sessionId: 'branch-implementer',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-build-output',
          toolName: 'terminal_output',
          status: 'success',
          data: { id: 'term-build', exitCode: 0 },
        } as never);
        return {
          result: 'Implementer wrote proof and build exited 0.',
          taskId: 'task-implementer',
          childSessionId: 'branch-implementer',
          parentSessionId: 'root-1',
          vfsMode: 'shared' as const,
          vfsSessionId: 'root-1',
          copiedFiles: [],
          durationMs: 42,
        };
      }),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'fs_write', description: 'Write host file', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_spawn', description: 'Run terminal command', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_output', description: 'Read terminal output', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { projectPath: 'C:\\Projekty\\TurboProject2' },
        branchSessionIds: { implementer: 'branch-implementer' },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
    });

    expect(result.data.toolEvidence).toMatchObject({
      toolCallCount: 3,
      toolResultCount: 3,
      toolNames: ['fs_write', 'terminal_spawn', 'terminal_output'],
      successfulToolNames: ['fs_write', 'terminal_spawn', 'terminal_output'],
      targetPaths: [
        'C:\\Projekty\\TurboProject2\\src\\runtime-proof.ts',
        'C:\\Projekty\\TurboProject2',
      ],
    });
  });

  it('allows architecture runs to override subagent iteration budget from context', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          maxArchitectureSubagentIterations: 6,
          maxArchitectureSubagentIterationsBySlot: { [slot.id]: 5 },
        },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].maxIterations).toBe(5);
  });

  it('prefers node maxToolAttempts over persona, context, and global tool budgets', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    const node = schema.nodes.find((candidate) => candidate.roleSlotId === slot?.id);
    if (!slot || !node) throw new Error('Expected slot and node');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const personaService = {
      getSessionConfig: vi.fn().mockResolvedValue({ maxToolAttempts: 60 }),
    } as unknown as import('../persona/persona.service').PersonaService;
    const credentialsService = {
      getMaxToolAttempts: vi.fn().mockResolvedValue(40),
    } as unknown as import('../credentials/credentials.service').CredentialsService;
    const service = new ArchitectureRoleExecutorService(subagentRuntime, personaService, credentialsService);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { maxArchitectureSubagentIterations: 20 },
      },
      slot,
      node: { ...node, maxToolAttempts: 100 },
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].maxIterations).toBe(100);
  });

  it('prefers persona maxToolAttempts over context and global tool budgets when node override is absent', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const personaService = {
      getSessionConfig: vi.fn().mockResolvedValue({ maxToolAttempts: 60 }),
    } as unknown as import('../persona/persona.service').PersonaService;
    const credentialsService = {
      getMaxToolAttempts: vi.fn().mockResolvedValue(40),
    } as unknown as import('../credentials/credentials.service').CredentialsService;
    const service = new ArchitectureRoleExecutorService(subagentRuntime, personaService, credentialsService);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { maxArchitectureSubagentIterations: 20 },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].maxIterations).toBe(60);
  });

  it('falls back to global maxToolAttempts when node, persona, and context overrides are absent', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const personaService = {
      getSessionConfig: vi.fn().mockResolvedValue({ maxToolAttempts: null }),
    } as unknown as import('../persona/persona.service').PersonaService;
    const credentialsService = {
      getMaxToolAttempts: vi.fn().mockResolvedValue(40),
    } as unknown as import('../credentials/credentials.service').CredentialsService;
    const service = new ArchitectureRoleExecutorService(subagentRuntime, personaService, credentialsService);

    await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].maxIterations).toBe(40);
  });

  it('allows architecture graph runs to use high subagent iteration budgets when explicitly configured', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { maxArchitectureSubagentIterations: 25 },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].maxIterations).toBe(25);
  });

  it('uses the higher shared default iteration budget for non-tool-executor slots', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots.find((candidate) => candidate.slotType === 'participant');
    if (!slot) throw new Error('Expected participant slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].maxIterations).toBe(30);
  });

  it('returns partial tool evidence when a subagent errors after CLI work starts', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    const slot = schema?.roleSlots.find((candidate) => candidate.id === 'orchestrator');
    if (!schema || !slot) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', {
          callId: 'call-cli',
          toolName: 'run_cli_agent',
          args: { workdir: 'C:\\Projekty\\TurboProject2' },
          sessionId: 'branch-orchestrator',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-cli',
          toolName: 'run_cli_agent',
          status: 'error',
          errorMessage: 'CLI agent timed out after writing files',
          sessionId: 'branch-orchestrator',
        } as never);
        throw new Error('Sub-agent timed out after 1200000ms');
      }),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'run_cli_agent', description: 'Run CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
        context: {
          projectPath: 'C:\\Projekty\\TurboProject2',
          allowArchitectureOrchestratorSubagents: true,
        },
      },
      slot,
      branchSessionId: 'branch-orchestrator',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    expect(result.message).toContain('hit a recoverable branch error');
    expect(result.data.recoverableRuntimeError).toBe('Sub-agent timed out after 1200000ms');
    expect(result.data.route_to).toEqual({
      targetNodeId: 'implementer',
      response: 'recoverable branch error after partial tool evidence; inspect worktree and continue',
    });
    expect(result.data.toolEvidence).toMatchObject({
      toolCallCount: 1,
      toolResultCount: 1,
      toolNames: ['run_cli_agent'],
      targetPaths: ['C:\\Projekty\\TurboProject2'],
    });
  });

  it('fails the node when an unanswered budget gate timed out, even after partial tool evidence (T-43b)', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    const slot = schema?.roleSlots.find((candidate) => candidate.id === 'orchestrator');
    if (!schema || !slot) throw new Error('Expected orchestrator slot');
    const timeoutError = createWorkflowError('TIMEOUT',
      'Budget extension was not answered within 10 min; the agent stopped at 30/30 tool iterations.',
      { source: 'agent-budget-approval', retryable: false });
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', { callId: 'call-1', toolName: 'fs_read', args: {}, sessionId: 'branch-orchestrator', agentRun: undefined as never });
        request.emit?.('tool:result', { callId: 'call-1', toolName: 'fs_read', status: 'success', sessionId: 'branch-orchestrator' } as never);
        throw timeoutError;
      }),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await expect(service.execute({
      schema,
      run: { ...createRun('subagent_execution'), branchSessionIds: { orchestrator: 'branch-orchestrator' },
        context: { allowArchitectureOrchestratorSubagents: true } },
      slot,
      branchSessionId: 'branch-orchestrator',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    })).rejects.toBe(timeoutError);
  });

  it('allows architecture runs to override subagent timeout budget from context', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          maxArchitectureSubagentTimeoutMs: 600_000,
          maxArchitectureSubagentTimeoutMsBySlot: { [slot.id]: 900_000 },
        },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].timeoutMs).toBe(900_000);
  });

  it('grants VFS write tools only to architecture tool executor slots by default', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', {
          callId: 'call-write',
          toolName: 'vfs_write',
          args: { filePath: 'project/proof.md' },
          sessionId: 'branch-implementer',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-write',
          toolName: 'vfs_write',
          status: 'success',
          data: { filePath: 'project/proof.md' },
        } as never);
        return {
        result: 'Implemented artifacts',
        taskId: 'task-implementer',
        childSessionId: 'branch-implementer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
        };
      }),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_spawn', description: 'Run terminal', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_output', description: 'Read terminal output', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { implementer: 'branch-implementer' },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, implementer);
    expect(call?.autoApproveTools).toEqual(['vfs_write', 'spawn_cli_agent', 'message_cli_agent']);
    expect(call?.maxIterations).toBe(30);
    expect(call?.objective).toContain('Slot: Implementer (tool_executor)');
    expect(call?.objective).toContain('Act as an execution slot, not a planner.');
    expect(call?.objective).toContain('create or update the required artifacts first with vfs_write, fs_edit (surgical change to an existing host file), fs_write (new host file), or a durable CLI child agent');
    expect(call?.objective).toContain('An implementer cannot pass by only inspecting an existing artifact or running build/test commands');
    expect(call?.objective).toContain('build-only work belongs to verifier slots');
    expect(call?.objective).toContain('Do not spend early tool calls on environment probes');
    expect(call?.objective).toContain('After an implementer has visible write evidence');
    expect(call?.objective).toContain('use VFS or host-project reads as evidence unless terminal tools are available');
    expect(call?.objective).toContain('Do not claim runtime proof unless a visible tool result proves it.');
    expect(result.data.toolEvidence).toMatchObject({
      toolCallCount: 1,
      toolResultCount: 1,
      toolNames: ['vfs_write'],
      successfulToolNames: ['vfs_write'],
    });
    expect(result.data.stream).toMatchObject({
      toolCallCount: 1,
      toolResultCount: 1,
    });
  });

  it.each(['fs_list', 'fs_read'])('preserves implementer corrective reads after unrelated upstream %s evidence', async (upstreamTool) => {
    const schema = getGoalMasterSchema();
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Implementer wrote accessibility polish.',
        taskId: 'task-implementer',
        childSessionId: 'branch-implementer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
        toolEvidence: {
          toolCallCount: 1,
          toolResultCount: 1,
          toolNames: ['fs_write'],
          successfulToolNames: ['fs_write'],
          targetPaths: ['C:\\Projekty\\TurboProject2\\src\\App.tsx'],
        },
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_spawn', description: 'Run terminal', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_output', description: 'Read terminal output', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const incomingEvents: ArchitectureExecutionEvent[] = [{
      id: 'event-implementer',
      runId: 'run-1',
      sequence: 1,
      type: 'participant_output',
      message: 'Implementer gathered project evidence.',
      data: {
        toolEvidence: {
          toolCallCount: 1,
          toolResultCount: 1,
          toolNames: [upstreamTool],
          successfulToolNames: [upstreamTool],
          targetPaths: ['C:\\Projekty\\TurboProject2\\unrelated.ts'],
        },
      },
      createdAt: Date.now(),
    }];
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          projectPath: 'C:\\Projekty\\TurboProject2',
          executionCwd: 'C:\\Projekty\\TurboProject2',
          architectureCliAgentsEnabled: false,
        },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
      incomingEvents,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    const architectureContext = {
      projectPath: 'C:\\Projekty\\TurboProject2',
      executionCwd: 'C:\\Projekty\\TurboProject2',
      architectureCliAgentsEnabled: false,
    };
    expectSlotPolicy(call, implementer, architectureContext, incomingEvents);
    expect(slotToolNames(call)).toEqual(expect.arrayContaining([
      'fs_read', 'fs_list', 'vfs_read', 'vfs_list', 'fs_edit', 'fs_write', 'terminal_output',
    ]));
    expect(slotToolNames(call)).not.toContain('spawn_cli_agent');
  });

  it('grants host project read tools to non-executor slots when a local project path is configured', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Inspected project',
        taskId: 'task-project-read',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { projectPath: 'C:\\Projekty\\bitecs-gpu---shared-memory-explorer' },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    const architectureContext = { projectPath: 'C:\\Projekty\\bitecs-gpu---shared-memory-explorer' };
    expectSlotPolicy(call, slot, architectureContext);
    expect(slotToolNames(call)).not.toContain('fs_write');
    expect(call?.objective).toContain('Local host project path: C:\\Projekty\\bitecs-gpu---shared-memory-explorer');
    expect(call?.objective).toContain('call fs_list or fs_read first');
    expect(call?.objective).toContain('Use fs_list for directories and fs_read only for files.');
    expect(call?.objective).toContain('If fs_read returns NOT_A_FILE, switch to fs_list');
  });

  it('grants host project write tools only to tool executor slots without auto-approving them by default', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Implemented host project artifact',
        taskId: 'task-host-write',
        childSessionId: 'branch-implementer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { executionCwd: 'C:\\Projekty\\bitecs-gpu---shared-memory-explorer' },
        branchSessionIds: { implementer: 'branch-implementer' },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    const architectureContext = { executionCwd: 'C:\\Projekty\\bitecs-gpu---shared-memory-explorer' };
    expectSlotPolicy(call, implementer, architectureContext);
    expect(call?.autoApproveTools).toEqual(['vfs_write', 'spawn_cli_agent', 'message_cli_agent']);
    expect(call?.objective).toContain('Use fs_write only from tool-executor slots when an approved implementation write is required.');
  });

  it('auto-approves host project writes for tool executor slots only when run context opts in', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Implemented host project artifact',
        taskId: 'task-host-write',
        childSessionId: 'branch-implementer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          projectPath: 'C:\\Projekty\\TurboProject2',
          autoApproveArchitectureProjectWrites: true,
        },
        branchSessionIds: { implementer: 'branch-implementer' },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expect(call?.autoApproveTools).toEqual(['vfs_write', 'spawn_cli_agent', 'message_cli_agent', 'fs_write', 'fs_edit']);
  });

  it('grants terminal tools to tool executor slots only when an execution cwd is configured', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const verifier = schema.roleSlots.find((slot) => slot.id === 'verifier');
    if (!verifier) throw new Error('Expected verifier slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Verified artifacts',
        taskId: 'task-verifier',
        childSessionId: 'branch-verifier',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_spawn', description: 'Run terminal', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_output', description: 'Read terminal output', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { executionCwd: 'C:\\Projekty\\kalio-forever' },
        branchSessionIds: { verifier: 'branch-verifier' },
      },
      slot: verifier,
      branchSessionId: 'branch-verifier',
      personaId: verifier.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, verifier, { executionCwd: 'C:\\Projekty\\kalio-forever' });
    expect(call?.autoApproveTools).toEqual(['vfs_write']);
  });

  it('auto-approves terminal spawn for tool executor slots only with explicit architecture terminal opt-in', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const verifier = schema.roleSlots.find((slot) => slot.id === 'verifier');
    if (!verifier) throw new Error('Expected verifier slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Tested artifacts',
        taskId: 'task-verifier',
        childSessionId: 'branch-verifier',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'terminal_spawn', description: 'Run terminal', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          executionCwd: 'C:\\Projekty\\TurboProject2',
          autoApproveArchitectureTerminal: true,
        },
        branchSessionIds: { verifier: 'branch-verifier' },
      },
      slot: verifier,
      branchSessionId: 'branch-verifier',
      personaId: verifier.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expect(call?.autoApproveTools).toEqual(['vfs_write', 'terminal_spawn']);
  });

  it('grants orchestration slots subagent and CLI-agent delegation tools', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const orchestrator = schema.roleSlots.find((slot) => slot.id === 'orchestrator');
    if (!orchestrator) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, next step ready)',
        taskId: 'task-orchestrator',
        childSessionId: 'branch-orchestrator',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 42,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
        { name: 'run_subagent', description: 'Run subagent', parameters: {}, requiresConfirmation: false },
        { name: 'spawn_subagent', description: 'Spawn subagent', parameters: {}, requiresConfirmation: false },
        { name: 'message_subagent', description: 'Message subagent', parameters: {}, requiresConfirmation: false },
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'message_cli_agent', description: 'Message CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
        { name: 'wait_for', description: 'Wait for async tool', parameters: {}, requiresConfirmation: false },
        { name: 'stop_cli_agent', description: 'Stop CLI agent', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
        context: {
          projectPath: 'C:\\Projekty\\TurboProject2',
          allowArchitectureOrchestratorSubagents: true,
        },
      },
      slot: orchestrator,
      branchSessionId: 'branch-orchestrator',
      personaId: orchestrator.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    const architectureContext = {
      projectPath: 'C:\\Projekty\\TurboProject2',
      allowArchitectureOrchestratorSubagents: true,
    };
    expectSlotPolicy(call, orchestrator, architectureContext);
    expect(slotToolNames(call)).not.toContain('stop_cli_agent');
    expect(slotToolNames(call)).not.toContain('fs_write');
    expect(call?.autoApproveTools).toEqual([
      'vfs_write',
      'spawn_cli_agent',
      'message_cli_agent',
    ]);
    expect(call?.objective).toContain('Act as the delivery orchestrator.');
    expect(call?.objective).toContain('prepare a task packet with owner, expected evidence, verification command');
    expect(call?.objective).toContain('Local host project path for delegation: C:\\Projekty\\TurboProject2');
    expect(call?.objective).toContain('Do not inspect host project files from this orchestrator slot by default');
    expect(call?.objective).not.toContain('call fs_list or fs_read first');
    expect(call?.objective).toContain('Treat CLI agents as delegated sub-agents at the architecture level');
    expect(call?.objective).toContain('Use spawn_cli_agent only when the architecture policy exposes it');
    expect(call?.objective).toContain('Copilot CLI is the implementation sub-agent backend');
    expect(call?.objective).toContain('Codex CLI is the conservative development or code-analysis sub-agent backend');
    expect(call?.objective).toContain('Gemini CLI is the broad analysis or brainstorming sub-agent backend');
    expect(call?.objective).toContain('CLI backend policy:');
    expect(call?.objective).toContain('Allowed CLI backends: gemini, copilot, codex.');
    expect(call?.objective).toContain('set agentId explicitly from this policy');
    expect(result.data.route_to).toBeUndefined();
  });

  it('keeps orchestrator routing-only by default even when CLI agents are globally available', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const orchestrator = schema.roleSlots.find((slot) => slot.id === 'orchestrator');
    if (!orchestrator) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, next step ready)',
        taskId: 'task-orchestrator',
        childSessionId: 'branch-orchestrator',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'run_subagent', description: 'Run subagent', parameters: {}, requiresConfirmation: false },
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'message_cli_agent', description: 'Message CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
        { name: 'wait_for', description: 'Wait for async tool', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
        context: {
          projectPath: 'C:\\Projekty\\TurboProject2',
          availableCliAgents: ['copilot', 'codex'],
        },
      },
      slot: orchestrator,
      branchSessionId: 'branch-orchestrator',
      personaId: orchestrator.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, orchestrator, {
      projectPath: 'C:\\Projekty\\TurboProject2',
      availableCliAgents: ['copilot', 'codex'],
    });
    expect(call?.autoApproveTools).toEqual(['vfs_write']);
    expect(call?.objective).toContain('CLI agents are unavailable for this run.');
    expect(call?.objective).toContain('route to the next architecture node instead');
    expect(call?.objective).not.toContain('Allowed CLI backends:');
  });

  it('hides CLI-agent tools when architecture context marks CLI agents unavailable', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const orchestrator = schema.roleSlots.find((slot) => slot.id === 'orchestrator');
    if (!orchestrator) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, next step ready)',
        taskId: 'task-orchestrator',
        childSessionId: 'branch-orchestrator',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'run_subagent', description: 'Run subagent', parameters: {}, requiresConfirmation: false },
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'message_cli_agent', description: 'Message CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
        { name: 'stop_cli_agent', description: 'Stop CLI agent', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
        context: {
          availableCliAgents: [],
          allowArchitectureCliStop: true,
        },
      },
      slot: orchestrator,
      branchSessionId: 'branch-orchestrator',
      personaId: orchestrator.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, orchestrator, {
      availableCliAgents: [],
      allowArchitectureCliStop: true,
    });
    expect(call?.autoApproveTools).toEqual(['vfs_write']);
    expect(call?.objective).toContain('CLI agents are unavailable for this run.');
    expect(call?.objective).toContain('route to the next architecture node instead');
    expect(call?.objective).not.toContain('Use spawn_cli_agent to create CLI child agents');
    expect(call?.objective).not.toContain('Allowed CLI backends:');
  });

  it('requires Implementer write capability in Goal Guard proof mode', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Implementation proof written.',
        taskId: 'task-implementer',
        childSessionId: 'branch-implementer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { implementer: 'branch-implementer' },
        context: { requireGoalMasterLoopProof: true },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, implementer, { requireGoalMasterLoopProof: true });
    expect(call?.autoApproveTools).toEqual(['vfs_write', 'spawn_cli_agent', 'message_cli_agent']);
    expect(call?.objective).toContain('Implementation proof mode: the Implementer must create or update at least one artifact with vfs_write');
  });

  it('requires Implementer write capability when strict Implementer proof is enabled alone', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Implementation proof written.',
        taskId: 'task-implementer',
        childSessionId: 'branch-implementer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { implementer: 'branch-implementer' },
        context: { requireImplementerWriteProof: true },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, implementer, { requireImplementerWriteProof: true });
    expect(call?.autoApproveTools).toEqual(['vfs_write', 'spawn_cli_agent', 'message_cli_agent']);
    expect(call?.objective).toContain('Implementation proof mode: the Implementer must create or update at least one artifact with vfs_write');
  });

  it('grants host project write capability to strict Implementer proof runs when project writes are approved', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Implementation proof written.',
        taskId: 'task-implementer',
        childSessionId: 'branch-implementer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_write', description: 'Write host files', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { implementer: 'branch-implementer' },
        context: {
          requireImplementerWriteProof: true,
          projectPath: 'C:\\Projekty\\TurboProject2',
          autoApproveArchitectureProjectWrites: true,
        },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, implementer, {
      requireImplementerWriteProof: true,
      projectPath: 'C:\\Projekty\\TurboProject2',
      autoApproveArchitectureProjectWrites: true,
    });
    expect(call?.autoApproveTools).toEqual(['vfs_write', 'spawn_cli_agent', 'message_cli_agent', 'fs_write', 'fs_edit']);
    expect(call?.objective).toContain('use fs_edit to change existing host project files and fs_write only to create new ones');
  });

  it('lets implementer slots own durable CLI child implementation and exposes child session evidence downstream', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', {
          callId: 'call-cli',
          toolName: 'spawn_cli_agent',
          args: { workdir: 'C:\\Projekty\\TurboProject2' },
          sessionId: 'branch-implementer',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-cli',
          toolName: 'spawn_cli_agent',
          status: 'running',
          data: {
            childSessionId: 'cli-child-1',
            agentId: 'copilot',
            workdir: 'C:\\Projekty\\TurboProject2',
            status: 'running',
          },
        } as never);
        return {
          result: 'Spawned Copilot implementer child cli-child-1 and reported its status.',
          taskId: 'task-implementer',
          childSessionId: 'branch-implementer',
          parentSessionId: 'root-1',
          vfsMode: 'shared' as const,
          vfsSessionId: 'root-1',
          copiedFiles: [],
          durationMs: 42,
        };
      }),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_write', description: 'Write VFS files', parameters: {}, requiresConfirmation: true },
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'message_cli_agent', description: 'Message CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
        { name: 'wait_for', description: 'Wait for async tool', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { projectPath: 'C:\\Projekty\\TurboProject2' },
        branchSessionIds: { implementer: 'branch-implementer' },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, implementer, { projectPath: 'C:\\Projekty\\TurboProject2' });
    expect(call?.autoApproveTools).toEqual([
      'vfs_write',
      'spawn_cli_agent',
      'message_cli_agent',
    ]);
    expect(call?.objective).toContain('Preferred CLI backend: codex.');
    expect(call?.objective).toContain('Allowed CLI backends: codex, copilot.');
    expect(call?.objective).toContain('durable CLI child agent');
    expect(call?.objective).toContain('Do not spawn a second implementation path');
    expect(result.data.toolEvidence).toMatchObject({
      toolCallCount: 1,
      toolResultCount: 1,
      toolNames: ['spawn_cli_agent'],
      successfulToolNames: ['spawn_cli_agent'],
      targetPaths: ['C:\\Projekty\\TurboProject2'],
      childCliSessions: [
        {
          childSessionId: 'cli-child-1',
          agentId: 'copilot',
          workdir: 'C:\\Projekty\\TurboProject2',
          status: 'running',
        },
      ],
    });
  });

  it('summarizes failed get_cli_agent_status results as CLI child evidence', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const verifier = schema.roleSlots.find((slot) => slot.id === 'verifier');
    if (!verifier) throw new Error('Expected verifier slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', {
          callId: 'call-cli-status',
          toolName: 'get_cli_agent_status',
          args: { childSessionId: 'cli-child-failed' },
          sessionId: 'branch-verifier',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-cli-status',
          toolName: 'get_cli_agent_status',
          status: 'success',
          data: {
            childSessionId: 'cli-child-failed',
            agentId: 'gemini',
            workdir: 'C:\\Projekty\\TurboProject2',
            status: 'failed',
          },
        } as never);
        return {
          result: 'CLI child cli-child-failed failed acceptance verification.',
          taskId: 'task-verifier',
          childSessionId: 'branch-verifier',
          parentSessionId: 'root-1',
          vfsMode: 'shared' as const,
          vfsSessionId: 'root-1',
          copiedFiles: [],
          durationMs: 42,
        };
      }),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { verifier: 'branch-verifier' },
      },
      slot: verifier,
      branchSessionId: 'branch-verifier',
      personaId: verifier.defaultPersonaId,
    });

    expect(result.data.toolEvidence).toMatchObject({
      childCliSessions: [
        {
          childSessionId: 'cli-child-failed',
          agentId: 'gemini',
          workdir: 'C:\\Projekty\\TurboProject2',
          status: 'failed',
        },
      ],
    });
  });

  it('does not summarize failed get_cli_agent_status lookups without a runtime snapshot as CLI child evidence', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const implementer = schema.roleSlots.find((slot) => slot.id === 'implementer');
    if (!implementer) throw new Error('Expected implementer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('tool:start', {
          callId: 'call-cli-status-missing',
          toolName: 'get_cli_agent_status',
          args: { childSessionId: 'implementer' },
          sessionId: 'branch-implementer',
          agentRun: undefined as never,
        });
        request.emit?.('tool:result', {
          callId: 'call-cli-status-missing',
          toolName: 'get_cli_agent_status',
          status: 'error',
          errorMessage: 'CLI_AGENT_SESSION_NOT_FOUND: implementer',
        } as never);
        return {
          result: 'Status lookup failed because implementer is not a CLI child session id.',
          taskId: 'task-implementer',
          childSessionId: 'branch-implementer',
          parentSessionId: 'root-1',
          vfsMode: 'shared' as const,
          vfsSessionId: 'root-1',
          copiedFiles: [],
          durationMs: 42,
        };
      }),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { implementer: 'branch-implementer' },
      },
      slot: implementer,
      branchSessionId: 'branch-implementer',
      personaId: implementer.defaultPersonaId,
    });

    expect(result.data.toolEvidence).toMatchObject({
      toolCallCount: 1,
      toolResultCount: 1,
      toolNames: ['get_cli_agent_status'],
      successfulToolNames: [],
    });
    expect(result.data.toolEvidence).not.toHaveProperty('childCliSessions');
  });

  it('exposes stop_cli_agent to orchestration slots only with explicit run context opt-in', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const orchestrator = schema.roleSlots.find((slot) => slot.id === 'orchestrator');
    if (!orchestrator) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, next step ready)',
        taskId: 'task-orchestrator',
        childSessionId: 'branch-orchestrator',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'message_cli_agent', description: 'Message CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
        { name: 'stop_cli_agent', description: 'Stop CLI agent', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
        context: {
          allowArchitectureCliStop: true,
          allowArchitectureOrchestratorSubagents: true,
        },
      },
      slot: orchestrator,
      branchSessionId: 'branch-orchestrator',
      personaId: orchestrator.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expect(call?.slotPolicy?.allowedToolNames).toContain('stop_cli_agent');
    expect(call?.autoApproveTools).not.toContain('stop_cli_agent');
  });

  it('hides LLM subagent tools from orchestration slots unless explicitly enabled', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const orchestrator = schema.roleSlots.find((slot) => slot.id === 'orchestrator');
    if (!orchestrator) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, next step ready)',
        taskId: 'task-orchestrator',
        childSessionId: 'branch-orchestrator',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'run_subagent', description: 'Run child subagent', parameters: {}, requiresConfirmation: false },
        { name: 'spawn_subagent', description: 'Spawn child subagent', parameters: {}, requiresConfirmation: false },
        { name: 'message_subagent', description: 'Message child subagent', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);
    const baseInput = {
      schema,
      slot: orchestrator,
      branchSessionId: 'branch-orchestrator',
      personaId: orchestrator.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    };

    await service.execute({
      ...baseInput,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
      },
    });
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0]?.slotPolicy?.allowedToolNames).not.toEqual(
      expect.arrayContaining(['run_subagent', 'spawn_subagent', 'message_subagent']),
    );
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective).toContain('routerOutput.nextAction="route_to"');
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective).toContain('do not call run_subagent, spawn_subagent, or message_subagent');

    await service.execute({
      ...baseInput,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
        context: { allowArchitectureOrchestratorSubagents: true },
      },
    });
    expect(vi.mocked(subagentRuntime.runSubagent).mock.calls[1]?.[0]?.slotPolicy?.allowedToolNames).toEqual(
      expect.arrayContaining(['run_subagent', 'spawn_subagent', 'message_subagent']),
    );
  });

  it('lets architecture run context override CLI backend policy per slot', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const verifier = schema.roleSlots.find((slot) => slot.id === 'verifier');
    if (!verifier) throw new Error('Expected verifier slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Verifier checked configured backend policy.',
        taskId: 'task-verifier',
        childSessionId: 'branch-verifier',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { verifier: 'branch-verifier' },
        context: {
          cliBackendPolicy: {
            verifier: {
              preferred: 'gemini',
              allowed: ['gemini', 'codex'],
              purpose: 'Use Gemini for broad test analysis before Codex fallback',
            },
          },
        },
      },
      slot: verifier,
      branchSessionId: 'branch-verifier',
      personaId: verifier.defaultPersonaId,
    });

    const objective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    expect(objective).toContain('CLI backend policy:');
    expect(objective).toContain('Use Gemini for broad test analysis before Codex fallback.');
    expect(objective).toContain('Preferred CLI backend: gemini.');
    expect(objective).toContain('Allowed CLI backends: gemini, codex.');
  });

  it('adds user CLI model preferences to CLI-agent tool descriptions without leaking them into generic context', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const orchestrator = schema.roleSlots.find((slot) => slot.id === 'orchestrator');
    if (!orchestrator) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, next step ready)',
        taskId: 'task-orchestrator',
        childSessionId: 'branch-orchestrator',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'message_cli_agent', description: 'Message CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
        { name: 'fs_list', description: 'List host files', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          projectPath: 'C:\\Projekty\\TurboProject2',
          allowArchitectureOrchestratorSubagents: true,
          cliAgentToolPreferences: {
            copilot: 'Prefer cheap implementation and avoid large exploratory rewrites.',
            codex: 'Use conservative verification only.',
          },
        },
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
      },
      slot: orchestrator,
      branchSessionId: 'branch-orchestrator',
      personaId: orchestrator.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    const toolNames = slotToolNames(call);
    expect(toolNames).toEqual(expect.arrayContaining(['spawn_cli_agent', 'get_cli_agent_status', 'fs_list']));
    expect(call?.slotPolicy?.applyCliDescriptionPreferences).toBe(true);
    expect(call?.objective).not.toContain('cliAgentToolPreferences');
  });

  it('formats structured CLI preferences with model labels in CLI-agent tool descriptions', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const orchestrator = schema.roleSlots.find((slot) => slot.id === 'orchestrator');
    if (!orchestrator) throw new Error('Expected orchestrator slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, next step ready)',
        taskId: 'task-orchestrator',
        childSessionId: 'branch-orchestrator',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'spawn_cli_agent', description: 'Spawn CLI agent', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          allowArchitectureOrchestratorSubagents: true,
          cliAgentToolPreferences: {
            copilot: {
              model: 'gpt-4.1',
              preference: 'Prefer cheap implementation.',
            },
            gemini: {
              model: 'gemini-2.5-pro',
              preference: 'Use for brainstorming.',
            },
          },
        },
        branchSessionIds: { orchestrator: 'branch-orchestrator' },
      },
      slot: orchestrator,
      branchSessionId: 'branch-orchestrator',
      personaId: orchestrator.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expect(call?.slotPolicy?.applyCliDescriptionPreferences).toBe(true);
    expect(slotToolNames(call)).toContain('spawn_cli_agent');
  });

  it('lets Goal Master delegate review checks without granting write-capable CLI tools', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const judge = schema.roleSlots.find((slot) => slot.id === 'goal_master');
    if (!judge) throw new Error('Expected Goal Master slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(final-artifact, accepted)',
        taskId: 'task-judge',
        childSessionId: 'branch-goal',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_list', description: 'List VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'run_subagent', description: 'Run subagent', parameters: {}, requiresConfirmation: false },
        { name: 'spawn_subagent', description: 'Spawn subagent', parameters: {}, requiresConfirmation: false },
        { name: 'message_subagent', description: 'Message subagent', parameters: {}, requiresConfirmation: false },
        { name: 'run_cli_agent', description: 'Run CLI agent', parameters: {}, requiresConfirmation: true },
        { name: 'get_cli_agent_status', description: 'Get CLI status', parameters: {}, requiresConfirmation: false },
        { name: 'wait_for', description: 'Wait for async tool', parameters: {}, requiresConfirmation: false },
        { name: 'stop_cli_agent', description: 'Stop CLI agent', parameters: {}, requiresConfirmation: true },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { goal_master: 'branch-goal' },
      },
      slot: judge,
      branchSessionId: 'branch-goal',
      personaId: judge.defaultPersonaId,
      outgoingNodeIds: ['final-artifact', 'implementer'],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, judge);
    expect(slotToolNames(call)).not.toContain('spawn_subagent');
    expect(slotToolNames(call)).not.toContain('message_subagent');
    expect(slotToolNames(call)).not.toContain('run_cli_agent');
    expect(slotToolNames(call)).not.toContain('stop_cli_agent');
    expect(call?.objective).toContain('You may delegate focused review checks with synchronous run_subagent and inspect CLI child-session status');
    expect(call?.objective).toContain('do not spawn background review agents from this judge slot');
  });

  it('allows longer subagent execution for synthesis and finalizer slots', async () => {
    const schema = getSchema();
    const finalizer = schema.roleSlots.find((slot) => slot.slotType === 'finalizer');
    if (!finalizer) throw new Error('Expected finalizer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Final answer',
        taskId: 'task-final',
        childSessionId: 'branch-final',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot: finalizer,
      branchSessionId: 'branch-final',
      personaId: finalizer.defaultPersonaId,
    });

    expect(subagentRuntime.runSubagent).toHaveBeenCalledWith(expect.objectContaining({
      timeoutMs: 300_000,
    }));
  });

  it('does not grant tools to finalizer slots', async () => {
    const schema = getSchema();
    const finalizer = schema.roleSlots.find((slot) => slot.slotType === 'finalizer');
    if (!finalizer) throw new Error('Expected finalizer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Final answer',
        taskId: 'task-final',
        childSessionId: 'branch-final',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const toolDispatch = {
      getToolMetas: vi.fn((): ToolMeta[] => [
        { name: 'vfs_read', description: 'Read VFS files', parameters: {}, requiresConfirmation: false },
        { name: 'fs_read', description: 'Read host files', parameters: {}, requiresConfirmation: false },
      ]),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: { projectPath: 'C:\\Projekty\\bitecs-gpu---shared-memory-explorer' },
      },
      slot: finalizer,
      branchSessionId: 'branch-final',
      personaId: finalizer.defaultPersonaId,
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    expectSlotPolicy(call, finalizer, { projectPath: 'C:\\Projekty\\bitecs-gpu---shared-memory-explorer' });
    expect(call?.objective).toContain('Do not call tools or start a new investigation.');
    expect(call?.objective).not.toContain('call fs_list or fs_read first');
    expect(call?.objective).not.toContain('Local host project path:');
  });

  it('shows attached VFS file paths in subagent objectives without leaking hydration control keys', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        context: {
          hydrateFromSessionId: 'parent-1',
          hydrateTargetPrefix: 'project',
          hydrateFilePaths: ['project/App.tsx', 'project/README.md'],
          priority: 'ship_mvp',
        },
      },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    const objective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    expect(objective).toContain('Attached VFS project files:');
    expect(objective).toContain('- project/App.tsx');
    expect(objective).toContain('call vfs_read or vfs_grep_search first');
    expect(objective).toContain('Context: {"priority":"ship_mvp"}');
    expect(objective).not.toContain('hydrateFromSessionId');
  });

  it('wraps subagent streaming events for architecture branch collection', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const parentEvents: Array<{ event: string; delta?: string }> = [];
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async (request) => {
        request.emit?.('agent:start', {
          sessionId: 'branch-1',
          turnId: 'turn-1',
          agentRun: { agentRunId: 'agent-1', agentType: 'subagent' },
        });
        request.emit?.('chat:chunk', {
          sessionId: 'branch-1',
          messageId: 'message-1',
          delta: 'hello ',
          done: false,
        });
        request.emit?.('chat:chunk', {
          sessionId: 'branch-1',
          messageId: 'message-1',
          delta: 'router',
          done: false,
        });
        request.emit?.('chat:complete', {
          sessionId: 'branch-1',
          messageId: 'message-1',
        });
        return {
          result: 'hello router',
          taskId: 'task-1',
          childSessionId: 'branch-1',
          parentSessionId: 'root-1',
          vfsMode: 'shared' as const,
          vfsSessionId: 'root-1',
          copiedFiles: [],
          durationMs: 7,
        };
      }),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      node: { id: 'agent-1', label: 'Agent 1', kind: 'role', roleSlotId: slot.id },
      emit: (event, data) => {
        const payload: Record<string, unknown> = isRecord(data) ? data : {};
        const delta = payload['delta'];
        parentEvents.push({
          event,
          delta: event === 'chat:chunk' && typeof delta === 'string' ? delta : undefined,
        });
      },
    });

    expect(parentEvents).toEqual([
      { event: 'agent:start', delta: undefined },
      { event: 'chat:chunk', delta: 'hello ' },
      { event: 'chat:chunk', delta: 'router' },
      { event: 'chat:complete', delta: undefined },
    ]);
    expect(result.data.stream).toMatchObject({
      streamGroupId: 'architecture:run-1:agent-1',
      runId: 'run-1',
      nodeId: 'agent-1',
      roleSlotId: 'pragmatist',
      branchSessionId: 'branch-1',
      personaId: 'dev',
      status: 'completed',
      chunkCount: 2,
    });
    expect(result.data.stream).not.toHaveProperty('text');
    expect(result.data.stream).not.toHaveProperty('events');
  });

  it('ignores prose route_to responses even when they contain a valid-looking target', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(router, Use option (A) and preserve validation notes (required).)',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['router'],
    });

    expect(result.data.route_to).toBeUndefined();
  });

  it('ignores prose nextAction route_to target arguments from router outputs', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: "NO-GO. nextAction: route_to(targetNodeId='router', response={\"reason\":\"evidence missing\"})",
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['router'],
    });

    expect(result.data.route_to).toBeUndefined();
  });

  it('routes from structured routerOutput nextAction when route_to prose is missing', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
  const subagentRuntime: SubagentRuntimePort = {
    runSubagent: vi.fn(async () => ({
        result: 'The failed build requires another implementation pass.',
        structuredOutput: routeOutput('implementer', 'Fix the failed build without adding dependencies.'),
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      node: { id: 'router', label: 'Router', kind: 'router', roleSlotId: slot.id, x: 0, y: 0 },
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['implementer'],
    });

    expect(result.data.route_to).toEqual({
      targetNodeId: 'implementer',
      response: 'Fix the failed build without adding dependencies.',
    });
    expect(result.message).toContain('handed off to implementer');
    expect(result.message).toContain('Fix the failed build without adding dependencies.');
  });

  it('keeps structured finalize routerOutput without inventing route_to control data', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const structuredOutput = finalizeOutput('Merge the accepted evidence into the final artifact.');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Finalizing from typed contract.',
        structuredOutput,
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['final-artifact'],
    });

    expect(result.data.routerOutput).toEqual(structuredOutput);
    expect(result.data.route_to).toBeUndefined();
  });

  it('ignores routerOutput JSON embedded in assistant text when structuredOutput is absent', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: [
          'route_to(router, preserve explicit route)',
          '```json',
          JSON.stringify(routeOutput('implementer', 'Use the structured route.')),
          '```',
        ].join('\n'),
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['router', 'implementer'],
    });

    expect(result.data.route_to).toBeUndefined();
    expect(result.data.routerOutput).toBeUndefined();
  });

  it('prefers provider structuredOutput routes over conflicting prose route_to text', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(router, preserve explicit route)',
        structuredOutput: routeOutput('implementer', 'Use the structured route.'),
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['router', 'implementer'],
    });

    expect(result.data.route_to).toEqual({
      targetNodeId: 'implementer',
      response: 'Use the structured route.',
    });
  });

  it('ignores structured route JSON when target is not an outgoing node', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: [
          'The answer includes routing-shaped JSON for an unavailable node.',
          '```json',
          JSON.stringify(routeOutput('implementer', 'This target is not available from here.')),
          '```',
        ].join('\n'),
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
      outgoingNodeIds: ['router'],
    });

    expect(result.data.route_to).toBeUndefined();
  });

  it('applies per-slot context policy before building subagent objectives', async () => {
    const schema = {
      ...getSchema(),
      contextPolicy: {
        includeUserTask: true,
        includeProjectMemory: true,
        includeBrowserSession: true,
        includePriorDecisions: true,
        perSlotOverrides: {
          pragmatist: {
            includeBrowserSession: false,
            includePriorDecisions: false,
            includeOtherAgentOutputs: false,
          },
          router: {
            contextCompression: 'evidence_only' as const,
          },
        },
      },
    };
    const pragmatist = schema.roleSlots.find((slot) => slot.id === 'pragmatist');
    const router = schema.roleSlots.find((slot) => slot.id === 'router');
    if (!pragmatist || !router) throw new Error('Expected slots');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);
    const run = {
      ...createRun('subagent_execution'),
      branchSessionIds: { pragmatist: 'branch-1', router: 'branch-router' },
      context: {
        priority: 'ship_mvp',
        projectMemory: 'Use existing chat streaming.',
        browserSession: 'Current browser tab contains private page text.',
        priorDecisions: 'Previous ADR selected a single global router.',
        evidence: ['Architecture graph controls output filtering.'],
        notes: 'General scratch note.',
      },
    };

    await service.execute({
      schema,
      run,
      slot: pragmatist,
      branchSessionId: 'branch-1',
      personaId: pragmatist.defaultPersonaId,
      incomingEvents: [
        {
          id: 'event-shadow',
          runId: 'run-1',
          sequence: 1,
          type: 'participant_output',
          message: 'Shadow output must not leak to this slot.',
          nodeId: 'shadow',
          roleSlotId: 'shadow',
          createdAt: 1,
        },
      ],
    });
    await service.execute({
      schema,
      run,
      slot: router,
      branchSessionId: 'branch-router',
      personaId: router.defaultPersonaId,
      incomingEvents: [
        {
          id: 'event-agent',
          runId: 'run-1',
          sequence: 2,
          type: 'participant_output',
          message: 'Agent output for router.',
          nodeId: 'agent-1',
          roleSlotId: 'pragmatist',
          createdAt: 2,
        },
      ],
    });

    const pragmatistObjective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    const routerObjective = vi.mocked(subagentRuntime.runSubagent).mock.calls[1]?.[0].objective ?? '';
    expect(pragmatistObjective).toContain('Task: Pick a strategy.');
    expect(pragmatistObjective).toContain('"projectMemory":"Use existing chat streaming."');
    expect(pragmatistObjective).toContain('"priority":"ship_mvp"');
    expect(pragmatistObjective).not.toContain('Incoming graph outputs:');
    expect(pragmatistObjective).not.toContain('browserSession');
    expect(pragmatistObjective).not.toContain('priorDecisions');
    expect(pragmatistObjective).not.toContain('Shadow output must not leak');

    expect(routerObjective).toContain('Incoming graph outputs:');
    expect(routerObjective).toContain('Agent output for router.');
    expect(routerObjective).toContain('Do not claim files, tools, or capabilities unless incoming outputs explicitly prove them.');
    expect(routerObjective).toContain('"evidence":["Architecture graph controls output filtering."]');
    expect(routerObjective).not.toContain('projectMemory');
    expect(routerObjective).not.toContain('browserSession');
    expect(routerObjective).not.toContain('priorDecisions');
    expect(routerObjective).not.toContain('notes');
  });

  it('carries tool evidence and incomplete markers into downstream objectives', async () => {
    const schema = getSchema();
    const router = schema.roleSlots.find((slot) => slot.id === 'router');
    if (!router) throw new Error('Expected router slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Router result',
        taskId: 'task-router',
        childSessionId: 'branch-router',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { router: 'branch-router' },
      },
      slot: router,
      branchSessionId: 'branch-router',
      personaId: router.defaultPersonaId,
      incomingEvents: [
        {
          id: 'event-pragmatist',
          runId: 'run-1',
          sequence: 1,
          type: 'participant_output',
          message: 'Sub-agent stopped after 3 tool iterations without producing a final answer.',
          nodeId: 'pragmatist',
          roleSlotId: 'pragmatist',
          data: {
            incompleteReason: 'Subagent exhausted its tool loop without producing a final answer.',
            toolEvidence: {
              toolCallCount: 4,
              toolResultCount: 4,
              toolNames: ['fs_list', 'fs_read'],
              successfulToolNames: ['fs_list', 'fs_read'],
            },
          },
          createdAt: 2,
        },
      ],
    });

    const objective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    expect(objective).toContain('toolEvidence=4 result(s), successful=fs_list, fs_read');
    expect(objective).toContain('incomplete=Subagent exhausted its tool loop without producing a final answer.');
  });

  it('adds typed router handoff packets to downstream objectives', async () => {
    const schema = getSchema();
    const finalizer = schema.roleSlots.find((slot) => slot.slotType === 'finalizer');
    if (!finalizer) throw new Error('Expected finalizer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Finalizer result',
        taskId: 'task-finalizer',
        childSessionId: 'branch-finalizer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { finalizer: 'branch-finalizer' },
      },
      slot: finalizer,
      branchSessionId: 'branch-finalizer',
      personaId: finalizer.defaultPersonaId,
      incomingEvents: [
        {
          id: 'event-router',
          runId: 'run-1',
          sequence: 2,
          type: 'router_decision',
          message: 'Router selected final artifact.',
          nodeId: 'router',
          roleSlotId: 'router',
          routerOutput: {
            selectedStrategy: 'final-artifact',
            mergedDecision: 'Finalize from accepted backend and frontend evidence.',
            acceptedInputs: [
              { fromSlot: 'backend', insight: 'API runtime state is typed.', whyAccepted: 'direct evidence' },
              { fromSlot: 'frontend', insight: 'Execution graph uses backend projection.', whyAccepted: 'visible UI proof' },
            ],
            rejectedInputs: [
              { fromSlot: 'shadow', insight: 'Rewrite the graph editor now.', whyRejected: 'outside release scope' },
            ],
            unresolvedConflicts: ['Need explicit release caveat for auth hardening.'],
            risks: [{ risk: 'Frontend auth is weak.', mitigation: 'Call it out as a blocker before public release.', sourceSlot: 'frontend' }],
            confidence: 0.7,
            nextAction: 'route_to',
            targetNodeId: 'final-artifact',
            response: 'Write a Polish recommendation with evidence, risks, and next step.',
          },
          createdAt: 2,
        },
      ],
    });

    const objective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    expect(objective).toContain('Incoming handoff packets:');
    expect(objective).toContain('from=router target=final-artifact action=route_to confidence=70%');
    expect(objective).toContain('response=Write a Polish recommendation with evidence, risks, and next step.');
    expect(objective).toContain('accepted=backend: API runtime state is typed. (direct evidence) | frontend: Execution graph uses backend projection. (visible UI proof)');
    expect(objective).toContain('rejected=shadow: Rewrite the graph editor now. (outside release scope)');
    expect(objective).toContain('conflicts=Need explicit release caveat for auth hardening.');
    expect(objective).toContain('risks=frontend: Frontend auth is weak. -> Call it out as a blocker before public release.');
  });

  it('gives judge slots a strict evidence-only continuation contract', async () => {
    const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
    if (!schema) throw new Error('Expected Goal Master schema');
    const judge = schema.roleSlots.find((slot) => slot.id === 'goal_master');
    if (!judge) throw new Error('Expected Goal Master slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'route_to(implementer, evidence incomplete)',
        taskId: 'task-judge',
        childSessionId: 'branch-goal',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot: judge,
      branchSessionId: 'branch-goal',
      personaId: judge.defaultPersonaId,
      outgoingNodeIds: ['final-artifact', 'implementer'],
      incomingEvents: [
        {
          id: 'event-tester',
          runId: 'run-1',
          sequence: 1,
          type: 'participant_output',
          message: 'Tester says evidence is incomplete.',
          nodeId: 'tester',
          roleSlotId: 'tester',
          createdAt: 1,
        },
      ],
    });

    const objective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    expect(objective).toContain('Act as a strict Goal Master judge.');
    expect(objective).toContain('Do not invent previous passes, hidden work, files, tests, or approvals.');
    expect(objective).toContain('Route to the final artifact only when incoming graph outputs prove the goal is complete.');
    expect(objective).toContain('Available next nodes are final-artifact, implementer.');
    expect(objective).toContain('partial delivery is not completion');
    expect(objective).toContain('contradicts a documented contract');
    expect(objective).toContain('Tester says evidence is incomplete.');
  });

  it('applies per-slot evidence filtering and tool-result overrides when building objectives', async () => {
    const schema = {
      ...getSchema(),
      contextPolicy: {
        includeUserTask: true,
        includeProjectMemory: false,
        includeBrowserSession: false,
        includePriorDecisions: false,
        contextCompression: 'summary' as const,
        includeToolResults: false,
        perSlotOverrides: {
          pragmatist: {
            includeUserTask: false,
            includeToolResults: true,
            includeBrowserSession: false,
          },
          router: {
            contextCompression: 'evidence_only' as const,
            includeToolResults: true,
          },
        },
      },
    };
    const pragmatist = schema.roleSlots.find((slot) => slot.id === 'pragmatist');
    const router = schema.roleSlots.find((slot) => slot.id === 'router');
    if (!pragmatist || !router) {
      throw new Error('Expected slots');
    }
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Subagent result',
        taskId: 'task-1',
        childSessionId: 'branch-1',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);
    const run = {
      ...createRun('subagent_execution'),
      branchSessionIds: { pragmatist: 'branch-1', router: 'branch-router' },
      context: {
        priority: 'ship_mvp',
        projectMemory: 'Release notes are in the shared doc.',
        browserSession: 'Hidden tab with credentials.',
        priorDecisions: 'No browser calls were allowed.',
        evidence: ['Coverage is good.'],
        citations: ['RFC-123'],
        toolResults: [{ name: 'scan', passed: true }],
      },
    };

    await service.execute({
      schema,
      run,
      slot: pragmatist,
      branchSessionId: 'branch-1',
      personaId: pragmatist.defaultPersonaId,
      incomingEvents: [],
    });
    await service.execute({
      schema,
      run,
      slot: router,
      branchSessionId: 'branch-router',
      personaId: router.defaultPersonaId,
      incomingEvents: [
        {
          id: 'event-agent',
          runId: 'run-1',
          sequence: 1,
          type: 'participant_output',
          message: 'Analyst proposes option A.',
          nodeId: 'analyst',
          roleSlotId: 'analyst',
          createdAt: 2,
        },
      ],
    });

    const pragmatistObjective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    const routerObjective = vi.mocked(subagentRuntime.runSubagent).mock.calls[1]?.[0].objective ?? '';
    expect(pragmatistObjective).not.toContain('Task: Pick a strategy.');
    expect(pragmatistObjective).toContain('"priority":"ship_mvp"');
    expect(pragmatistObjective).not.toContain('projectMemory');
    expect(pragmatistObjective).not.toContain('browserSession');
    expect(pragmatistObjective).toContain('"toolResults":[{"name":"scan","passed":true}]');
    expect(routerObjective).toContain('Incoming graph outputs:');
    expect(routerObjective).toContain('Analyst proposes option A.');
    expect(routerObjective).toContain('Task: Pick a strategy.');
    expect(routerObjective).toContain('"evidence":["Coverage is good."]');
    expect(routerObjective).toContain('"citations":["RFC-123"]');
    expect(routerObjective).toContain('"toolResults":[{"name":"scan","passed":true}]');
    expect(routerObjective).not.toContain('projectMemory');
    expect(routerObjective).not.toContain('browserSession');
  });

  it('keeps merge-only routers on incoming outputs instead of repository tools', async () => {
    const schema = getSchema();
    const router = schema.roleSlots.find((slot) => slot.id === 'router');
    if (!router) throw new Error('Expected router slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Router result',
        taskId: 'task-router',
        childSessionId: 'branch-router',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { router: 'branch-router' },
        context: {
          projectPath: 'C:\\Projekty\\kalio-forever',
          executionCwd: 'C:\\Projekty\\kalio-forever',
          hydrateFilePaths: ['docs/spec.md'],
        },
      },
      slot: router,
      branchSessionId: 'branch-router',
      personaId: router.defaultPersonaId,
      incomingEvents: [
        {
          id: 'event-analyst',
          runId: 'run-1',
          sequence: 1,
          type: 'participant_output',
          message: 'Analyst recommends option A.',
          nodeId: 'analyst',
          roleSlotId: 'analyst',
          createdAt: 2,
        },
      ],
    });

    const call = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0];
    const objective = call?.objective ?? '';
    expect(call?.slotPolicy?.allowedToolNames).toEqual([]);
    expect(objective).toContain('Incoming graph outputs:');
    expect(objective).toContain('Analyst recommends option A.');
    expect(objective).not.toContain('Attached VFS project files:');
    expect(objective).not.toContain('Local host project path:');
    expect(objective).not.toContain('call fs_list or fs_read first');
  });

  it('guards finalizer objectives against unverified tool or file claims', async () => {
    const schema = getSchema();
    const finalizer = schema.roleSlots.find((slot) => slot.slotType === 'finalizer');
    if (!finalizer) throw new Error('Expected finalizer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: 'Final answer',
        taskId: 'task-1',
        childSessionId: 'branch-finalizer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { finalizer: 'branch-finalizer' },
      },
      slot: finalizer,
      branchSessionId: 'branch-finalizer',
      personaId: finalizer.defaultPersonaId,
      incomingEvents: [
        {
          id: 'event-agent',
          runId: 'run-1',
          sequence: 1,
          type: 'participant_output',
          message: 'Only vfs_list returned an empty file list.',
          nodeId: 'agent-1',
          roleSlotId: 'pragmatist',
          createdAt: 2,
        },
      ],
    });

    const objective = vi.mocked(subagentRuntime.runSubagent).mock.calls[0]?.[0].objective ?? '';
    expect(objective).toContain('Produce the final user-facing answer from the incoming graph outputs.');
    expect(objective).toContain('Do not claim files, tools, or capabilities unless incoming outputs explicitly prove them.');
    expect(objective).toContain('structured output schema');
  });

  it('projects finalizer JSON contract into structured artifact status data', async () => {
    const schema = getGoalMasterSchema();
    const finalizer = schema.roleSlots.find((slot) => slot.slotType === 'finalizer');
    if (!finalizer) throw new Error('Expected finalizer slot');
  const subagentRuntime: SubagentRuntimePort = {
    runSubagent: vi.fn(async () => ({
        result: 'Build verification is incomplete.',
        structuredOutput: {
          status: 'blocked',
          blockingReason: 'Missing post-change build log.',
          evidence: ['src/runtimeProof.ts exists'],
          answer: 'Build verification is incomplete.',
        },
        taskId: 'task-finalizer',
        childSessionId: 'branch-finalizer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { finalizer: 'branch-finalizer' },
      },
      slot: finalizer,
      branchSessionId: 'branch-finalizer',
      personaId: finalizer.defaultPersonaId,
    });

    expect(result.data).toMatchObject({
      finalArtifactStatus: 'blocked',
      acceptanceStatus: 'blocked',
      blockingReason: 'Missing post-change build log.',
      evidence: ['src/runtimeProof.ts exists'],
      finalArtifactAnswer: 'Build verification is incomplete.',
    });
  });

  it('ignores finalizer JSON embedded in assistant text when structuredOutput is absent', async () => {
    const schema = getGoalMasterSchema();
    const finalizer = schema.roleSlots.find((slot) => slot.slotType === 'finalizer');
    if (!finalizer) throw new Error('Expected finalizer slot');
    const subagentRuntime: SubagentRuntimePort = {
      runSubagent: vi.fn(async () => ({
        result: [
          'Build verification is incomplete.',
          '```json',
          JSON.stringify({
            finalArtifact: {
              status: 'blocked',
              blockingReason: 'Missing post-change build log.',
              evidence: ['src/runtimeProof.ts exists'],
            },
          }),
          '```',
        ].join('\n'),
        taskId: 'task-finalizer',
        childSessionId: 'branch-finalizer',
        parentSessionId: 'root-1',
        vfsMode: 'shared' as const,
        vfsSessionId: 'root-1',
        copiedFiles: [],
        durationMs: 1,
      })),
    };
    const service = new ArchitectureRoleExecutorService(subagentRuntime);

    const result = await service.execute({
      schema,
      run: {
        ...createRun('subagent_execution'),
        branchSessionIds: { finalizer: 'branch-finalizer' },
      },
      slot: finalizer,
      branchSessionId: 'branch-finalizer',
      personaId: finalizer.defaultPersonaId,
    });

    expect(result.data.finalArtifactStatus).toBeUndefined();
    expect(result.data.acceptanceStatus).toBeUndefined();
    expect(result.data.blockingReason).toBeUndefined();
    expect(result.data.evidence).toBeUndefined();
  });

  it('falls back to prepared branch output when subagent runtime is unavailable', async () => {
    const schema = getSchema();
    const slot = schema.roleSlots[0];
    if (!slot) throw new Error('Expected slot');
    const service = new ArchitectureRoleExecutorService();

    const result = await service.execute({
      schema,
      run: createRun('subagent_execution'),
      slot,
      branchSessionId: 'branch-1',
      personaId: slot.defaultPersonaId,
    });

    expect(result.message).toContain('Pragmatist branch prepared');
    expect(result.data).toMatchObject({
      branchSessionId: 'branch-1',
      personaId: 'dev',
      executionMode: 'subagent_execution',
      fallbackReason: 'subagent_runtime_unavailable',
    });
  });
});

function getSchema(): ArchitectureSchema {
  const schema = new ArchitectureRegistryService().findOne('strategic-decision-council');
  if (!schema) throw new Error('Expected Strategic Decision Council schema');
  return schema;
}

function getGoalMasterSchema(): ArchitectureSchema {
  const schema = new ArchitectureRegistryService().findOne('goal-master-delivery-loop');
  if (!schema) throw new Error('Expected Goal Master Delivery Loop schema');
  return schema;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createRun(executionMode: ArchitectureRun['executionMode']): ArchitectureRun {
  return {
    id: 'run-1',
    schemaId: 'strategic-decision-council',
    prompt: 'Pick a strategy.',
    executionMode,
    rootSessionId: 'root-1',
    branchSessionIds: { pragmatist: 'branch-1' },
    status: 'running',
    createdAt: 1,
    updatedAt: 1,
  };
}
