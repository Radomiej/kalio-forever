import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession, ToolMeta, ToolResult } from '@kalio/types';
import {
  AGENT_BUDGET_APPROVAL_TIMEOUT_MS,
  AgentBudgetApprovalService,
} from '../agent-budget-approval.service';
import type { RuntimeAuditLogger } from '../runtime-audit-logger.service';
import type { StreamContext } from '../interfaces/stream-context.interface';
import type { InternalLLMChunk } from '../interfaces/llm-chunk.types';
import type { ILLMSource } from '../interfaces/llm-source.interface';
import type { StreamProcessorService } from '../stream-processor.service';
import type { ToolDispatchService } from '../tool-dispatch.service';
import type { SessionManagerService } from '../session-manager.service';
import type { SessionsService } from '../sessions.service';
import type { VFSService } from '../../vfs/vfs.service';
import type { PersonaService } from '../../persona/persona.service';
import type { TurnState } from '../turn-state';
import { makeSubagentRuntime } from './llm-runtime-test-harness';

const TIMEOUT_MESSAGE = 'Budget extension was not answered within 10 min; the agent stopped at 30/30 tool iterations.';

function makeService() {
  const runtimeAudit = { log: vi.fn().mockResolvedValue('audit-id') };
  const service = new AgentBudgetApprovalService(runtimeAudit as unknown as RuntimeAuditLogger);
  return { service, runtimeAudit };
}

function makeCtx(sessionId: string, abortSignal: AbortSignal, emit = vi.fn()): StreamContext {
  return { sessionId, turnId: 'turn-1', messageId: 'message-1', abortSignal, state: {} as StreamContext['state'], emit };
}

const judgeInput = {
  currentLimit: 30,
  usedIterations: 30,
  runtimeKind: 'agent-flow-branch' as const,
  nodeId: 'judge',
  roleSlotId: 'judge-slot',
  runId: 'journal-run-1',
  timeoutMs: AGENT_BUDGET_APPROVAL_TIMEOUT_MS,
};

describe('AgentBudgetApprovalService budget gate (T-43b)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('uses a 10 minute default timeout', () => {
    expect(AGENT_BUDGET_APPROVAL_TIMEOUT_MS).toBe(10 * 60 * 1000);
  });

  it('writes a requested audit entry with session, run, node and iterations', async () => {
    const { service, runtimeAudit } = makeService();
    const controller = new AbortController();
    void service.requestAdditionalBudget(makeCtx('judge-session', controller.signal), judgeInput).catch(() => undefined);
    expect(runtimeAudit.log).toHaveBeenCalledWith(expect.objectContaining({
      eventName: 'agent.budget.requested',
      sessionId: 'judge-session',
      runId: 'journal-run-1',
      nodeId: 'judge',
      turnId: 'turn-1',
      status: 'waiting_for_human',
      data: expect.objectContaining({ usedIterations: 30, currentLimit: 30, timeoutMs: AGENT_BUDGET_APPROVAL_TIMEOUT_MS }),
    }));
    controller.abort();
  });

  it('rejects with a clear non-retryable error after the timeout, clears pending and audits timed_out', async () => {
    const { service, runtimeAudit } = makeService();
    const emit = vi.fn();
    const promise = service.requestAdditionalBudget(makeCtx('judge-session', new AbortController().signal, emit), judgeInput);
    const outcome = promise.then(() => 'resolved', (error: unknown) => error);

    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS - 1);
    expect(service.getPendingApprovals('judge-session')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(TIMEOUT_MESSAGE);
    expect(error).toMatchObject({ code: 'TIMEOUT', retryable: false, source: 'agent-budget-approval' });
    expect(service.getPendingApprovals('judge-session')).toEqual([]);
    expect(emit).toHaveBeenCalledWith('agent:budget_invalidated', expect.objectContaining({ reason: 'cancelled' }));
    expect(runtimeAudit.log).toHaveBeenCalledWith(expect.objectContaining({
      eventName: 'agent.budget.resolved',
      status: 'failed',
      data: expect.objectContaining({ outcome: 'timed_out', usedIterations: 30, currentLimit: 30 }),
    }));
  });

  it('a grant at 9:59 wins and the timer no longer fires', async () => {
    const { service, runtimeAudit } = makeService();
    const promise = service.requestAdditionalBudget(makeCtx('judge-session', new AbortController().signal), judgeInput);
    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS - 1000);
    const [pending] = service.getPendingApprovals('judge-session');
    expect(service.resolveApproval(pending!.requestId, 'judge-session', 'allow_ten')).toBe('resolved');
    await expect(promise).resolves.toBe(40);
    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS);
    expect(runtimeAudit.log).toHaveBeenCalledWith(expect.objectContaining({
      eventName: 'agent.budget.resolved',
      data: expect.objectContaining({ outcome: 'granted', decision: 'allow_ten', approvedLimit: 40 }),
    }));
    expect(runtimeAudit.log).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ outcome: 'timed_out' }),
    }));
  });

  it('a late decision after timeout is a no-op: not_found for the socket, audited as ignored', async () => {
    const { service, runtimeAudit } = makeService();
    const promise = service.requestAdditionalBudget(makeCtx('judge-session', new AbortController().signal), judgeInput);
    const [pending] = service.getPendingApprovals('judge-session');
    const settled = promise.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS);
    await settled;
    expect(service.resolveApproval(pending!.requestId, 'judge-session', 'allow_ten')).toBe('not_found');
    expect(runtimeAudit.log).toHaveBeenCalledWith(expect.objectContaining({
      eventName: 'agent.budget.late_decision_ignored',
      sessionId: 'judge-session',
      data: expect.objectContaining({ requestId: pending!.requestId, decision: 'allow_ten', previousOutcome: 'timed_out' }),
    }));
    runtimeAudit.log.mockClear();
    expect(service.resolveApproval(pending!.requestId, 'other-session', 'allow_ten')).toBe('not_found');
    expect(runtimeAudit.log).not.toHaveBeenCalled();
  });

  it('Stop during the wait resolves null immediately, audits aborted and cancels the timer', async () => {
    const { service, runtimeAudit } = makeService();
    const controller = new AbortController();
    const promise = service.requestAdditionalBudget(makeCtx('judge-session', controller.signal), judgeInput);
    controller.abort();
    await expect(promise).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS);
    expect(runtimeAudit.log).toHaveBeenCalledWith(expect.objectContaining({
      eventName: 'agent.budget.resolved', status: 'cancelled', data: expect.objectContaining({ outcome: 'aborted' }),
    }));
    expect(runtimeAudit.log).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ outcome: 'timed_out' }),
    }));
  });

  it('a deny is audited as denied and still resolves null', async () => {
    const { service, runtimeAudit } = makeService();
    const promise = service.requestAdditionalBudget(makeCtx('judge-session', new AbortController().signal), judgeInput);
    const [pending] = service.getPendingApprovals('judge-session');
    expect(service.resolveApproval(pending!.requestId, 'judge-session', 'block')).toBe('resolved');
    await expect(promise).resolves.toBeNull();
    expect(runtimeAudit.log).toHaveBeenCalledWith(expect.objectContaining({
      eventName: 'agent.budget.resolved', data: expect.objectContaining({ outcome: 'denied', decision: 'block' }),
    }));
  });

  it('without timeoutMs (main chat) the gate keeps waiting', async () => {
    const { service } = makeService();
    const controller = new AbortController();
    const promise = service.requestAdditionalBudget(makeCtx('chat-session', controller.signal), {
      currentLimit: 5, usedIterations: 5, runtimeKind: 'chat',
    });
    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS * 3);
    expect(service.getPendingApprovals('chat-session')).toHaveLength(1);
    controller.abort();
    await expect(promise).resolves.toBeNull();
  });
});

async function* streamFrom(chunks: InternalLLMChunk[]): AsyncIterable<InternalLLMChunk> {
  for (const chunk of chunks) yield chunk;
}

const tools: ToolMeta[] = [
  { name: 'vfs_read', description: 'read file', parameters: {}, requiresConfirmation: false },
];

function makeSession(id: string, parentSessionId?: string): ChatSession {
  return { id, personaId: 'default', title: `Sub-agent: ${id}`, kind: 'subagent', parentSessionId, createdAt: 1, updatedAt: 1 };
}

describe('SubagentRuntimeService budget gate timeout (T-43b)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('fails the sub-agent turn with the timeout message while the wall-clock budget is paused', async () => {
    const sessionManager = {
      persistUserMessage: vi.fn().mockResolvedValue(undefined),
      persistAssistantMessage: vi.fn().mockResolvedValue(undefined),
      saveToolResult: vi.fn().mockResolvedValue(undefined),
      loadHistory: vi.fn().mockResolvedValue([]),
      loadHistoryForLLM: vi.fn().mockResolvedValue({ history: [], unboundedHistoryCount: 0 }),
    };
    const llmSource: ILLMSource = {
      stream: vi.fn(() => streamFrom([
        { type: 'tool_call', callId: 'read-1', name: 'vfs_read', args: { path: 'README.md' } },
        { type: 'done' },
      ])),
    };
    const processor = {
      process: vi.fn(async (chunk: InternalLLMChunk, ctx: StreamContext) => {
        if (chunk.type === 'tool_call') ctx.state.addToolCall({ id: chunk.callId, name: chunk.name, args: chunk.args });
        if (chunk.type === 'done') await sessionManager.persistAssistantMessage(ctx.sessionId, ctx.messageId, ctx.state as TurnState);
      }),
    };
    const { service: agentBudgetApprovals } = makeService();
    const runtime = makeSubagentRuntime({
      llmSource,
      streamProcessor: processor as unknown as StreamProcessorService,
      toolDispatch: {
        dispatch: vi.fn().mockResolvedValue({ callId: 'read-1', toolName: 'vfs_read', status: 'success', data: {} } satisfies ToolResult),
        getToolMetas: vi.fn(() => tools),
      } as unknown as ToolDispatchService,
      sessionManager: sessionManager as unknown as SessionManagerService,
      sessions: { createWithId: vi.fn(async (id: string, dto: { parentSessionId?: string }) => makeSession(id, dto.parentSessionId)) } as unknown as SessionsService,
      vfs: { copySessionFiles: vi.fn(() => []) } as unknown as VFSService,
      personaService: { getSessionConfig: vi.fn().mockResolvedValue({ systemPrompt: '', model: '', availableSkills: [], kv: {} }) } as unknown as PersonaService,
      agentBudgetApprovals,
    });
    const emit = vi.fn();
    const runPromise = runtime.runSubagent({
      parentSessionId: 'master',
      parentToolCallId: 'call-budget-timeout',
      objective: 'read once then wait for budget',
      availableTools: tools,
      timeoutMs: 50,
      maxIterations: 1,
      vfsMode: 'isolated',
      copyOutputs: false,
      emit,
    });
    const outcome = runPromise.then(() => 'resolved', (error: unknown) => error);

    await vi.waitFor(() => {
      expect(emit.mock.calls.map((call: unknown[]) => call[0])).toContain('agent:budget_required');
    });
    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS);

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      'Budget extension was not answered within 10 min; the agent stopped at 1/1 tool iterations.',
    );
    expect(emit).toHaveBeenCalledWith('chat:error', expect.objectContaining({
      message: 'Budget extension was not answered within 10 min; the agent stopped at 1/1 tool iterations.',
    }));
  });
});
