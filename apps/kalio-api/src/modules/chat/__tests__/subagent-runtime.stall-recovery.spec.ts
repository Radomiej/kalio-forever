import type { ChatSession, ExecutionProfile } from '@kalio/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SubagentRuntimeService } from '../subagent-runtime.service';
import type { LLMAgentLoopRequest, LLMAgentLoopResult } from '../llm-turn-runtime.types';
import { ArchitectureRoleExecutorService } from '../../architecture/architecture-role-executor';
import { createArchitectureGraphEvents } from '../../architecture/architecture-graph-runtime';
import { GOAL_MASTER_DELIVERY_LOOP } from '../../architecture/architecture-seed-schemas.goal-master';
import type { ArchitectureExecutionEvent, ArchitectureRun } from '@kalio/types';

afterEach(() => vi.useRealTimers());

describe('architecture -> subagent -> provider timeout recovery wiring', () => {
  it('drains a stalled turn, clears the poisoned thread and continues on the same branch with a new binding', async () => {
    vi.useFakeTimers();
    const profile: ExecutionProfile = { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2-1-high',
      enabled: true, approvalMode: 'kalio_strict', capabilitiesVersion: '1', createdAt: 1, updatedAt: 1 };
    const branch: ChatSession = { id: 'branch', kind: 'subagent', parentSessionId: 'root', personaId: 'devin',
      title: 'Implementer', executionProfileId: 'devin', externalThreadId: 'poisoned-acp', createdAt: 1, updatedAt: 1 };
    const sessions = { get: vi.fn(async () => ({ ...branch })), updateRuntimeContext: vi.fn(),
      bindExternalThread: vi.fn(async (_id: string, thread: string) => { branch.externalThreadId = thread; }) };
    const retired: string[] = [];
    const registry = { retireSession: vi.fn(async (id: string) => { retired.push(id); return true; }) };
    let active = 0;
    const loop = { runAgentLoop: vi.fn(async (input: LLMAgentLoopRequest): Promise<LLMAgentLoopResult> => {
      active++;
      try {
        input.emit('tool:start', { callId: 'read', toolName: 'fs_read', args: {}, sessionId: 'branch' });
        input.emit('tool:result', { callId: 'read', toolName: 'fs_read', status: 'success', sessionId: 'branch' });
        if (input.externalThreadId === 'poisoned-acp') {
          await new Promise<never>((_resolve, reject) => {
            input.abortSignal.addEventListener('abort', () => reject(input.abortSignal.reason), { once: true });
          });
        }
        expect(retired).toEqual(['branch']);
        expect(active).toBe(1);
        expect(input.externalThreadId).toBe('');
        await input.onExternalThreadBound?.('fresh-acp', { processEpoch: 'fresh-epoch' });
        input.emit('tool:start', { callId: 'write', toolName: 'fs_write', args: {}, sessionId: 'branch' });
        input.emit('tool:result', { callId: 'write', toolName: 'fs_write', status: 'success', sessionId: 'branch' });
        return { lastMessageId: 'answer', finalText: 'Artifact written', iterationCount: 1, finalLimit: 30,
          exhausted: false, aborted: false, emptyNoToolRetriesExhausted: false, maxIterationsReached: false };
      } finally { active--; }
    }) };
    const runtime = new SubagentRuntimeService({ stream: vi.fn() } as never, loop as never,
      { persistUserMessage: vi.fn(async () => ({ id: 'prompt' })), persistAssistantMessage: vi.fn() } as never,
      sessions as never, {} as never,
      { assembleForRuntime: vi.fn(async () => ({ effectiveSystemPrompt: '', toolMetas: [], personaConfig: {} })) } as never,
      { decide: vi.fn(async () => ({ allowedToolNames: [], tools: [] })) } as never,
      {} as never, undefined, undefined, undefined,
      { assertEnabled: vi.fn(async () => profile) } as never,
      undefined, undefined, undefined, undefined, undefined, registry as never);
    const schema = { ...GOAL_MASTER_DELIVERY_LOOP,
      roleSlots: GOAL_MASTER_DELIVERY_LOOP.roleSlots.filter(slot => slot.id === 'implementer'),
      nodes: [{ id: 'implementer', label: 'Implementer', kind: 'role' as const, roleSlotId: 'implementer' },
        { id: 'artifact', kind: 'artifact' as const, label: 'Artifact' }],
      edges: [{ id: 'done', fromNodeId: 'implementer', toNodeId: 'artifact' }],
    };
    const run: ArchitectureRun = { id: 'run', schemaId: schema.id, prompt: 'Write artifact', rootSessionId: 'root',
      executionMode: 'subagent_execution', branchSessionIds: { implementer: 'branch' }, status: 'running', createdAt: 1, updatedAt: 1 };
    const events: ArchitectureExecutionEvent[] = [];
    const executor = new ArchitectureRoleExecutorService(runtime);
    const running = createArchitectureGraphEvents({ schema, run, now: 1, roleExecutor: executor,
      personaForSlot: () => 'devin', onEvent: event => events.push(event) });
    await vi.advanceTimersByTimeAsync(300_001);
    await running;
    expect(loop.runAgentLoop).toHaveBeenCalledTimes(2);
    expect(registry.retireSession).toHaveBeenCalledOnce();
    expect(sessions.bindExternalThread.mock.calls.map(call => call[1])).toEqual(['', 'fresh-acp']);
    expect(events.filter(event => event.data?.event === 'role.retry')).toHaveLength(1);
    expect(events.some(event => event.type === 'final_artifact')).toBe(true);
    expect(runtime.getActiveRunStatus('branch')).toBeNull();
    expect(active).toBe(0);
  });
});
