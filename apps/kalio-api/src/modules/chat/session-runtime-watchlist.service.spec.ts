import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentFlowRunSnapshot, ChatSession } from '@kalio/types';
import { SessionRuntimeWatchlistService } from './session-runtime-watchlist.service';

describe('SessionRuntimeWatchlistService', () => {
  const sessions: ChatSession[] = [
    { id: 'root-active', personaId: 'default', title: 'Root active', createdAt: 1, updatedAt: 10 },
    { id: 'root-pending', personaId: 'default', title: 'Root pending', createdAt: 2, updatedAt: 20 },
    { id: 'child-pending', personaId: 'default', title: 'Child pending', parentSessionId: 'root-pending', createdAt: 3, updatedAt: 30 },
    { id: 'root-budget', personaId: 'default', title: 'Root budget', createdAt: 4, updatedAt: 40 },
    { id: 'root-flow', personaId: 'default', title: 'Root flow', createdAt: 5, updatedAt: 50 },
    { id: 'flow-child', personaId: 'default', title: 'Flow child', parentSessionId: 'root-flow', createdAt: 6, updatedAt: 60 },
    { id: 'root-retry', personaId: 'default', title: 'Root retry', createdAt: 7, updatedAt: 70 },
    { id: 'root-idle', personaId: 'default', title: 'Root idle', createdAt: 7, updatedAt: 70 },
  ];

  let service: SessionRuntimeWatchlistService;
  let sessionsService: { list: ReturnType<typeof vi.fn> };
  let pipeline: { getActiveSessionIds: ReturnType<typeof vi.fn>; getSessionStatusWithRun: ReturnType<typeof vi.fn> };
  let toolDispatch: { getPendingConfirmations: ReturnType<typeof vi.fn> };
  let approvals: { getPendingApprovals: ReturnType<typeof vi.fn> };
  let agentFlowRuntime: { findAll: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    sessionsService = {
      list: vi.fn().mockResolvedValue(sessions),
    };
    pipeline = {
      getActiveSessionIds: vi.fn().mockReturnValue(new Set(['root-active'])),
      getSessionStatusWithRun: vi.fn().mockImplementation((sessionId: string) => Promise.resolve({
        sessionId,
        active: false,
        queueLength: 0,
      })),
    };
    toolDispatch = {
      getPendingConfirmations: vi.fn().mockImplementation((sessionId: string) => (
        sessionId === 'child-pending' ? [{ requestId: 'confirm-1' }] : []
      )),
    };
    approvals = {
      getPendingApprovals: vi.fn().mockImplementation((sessionId: string) => (
        sessionId === 'root-budget' ? [{ requestId: 'budget-1' }] : []
      )),
    };
    const flowSnapshots: AgentFlowRunSnapshot[] = [
      {
        run: {
          runId: 'flow-1',
          parentSessionId: 'root-flow',
          childSessionId: 'flow-child',
          status: 'running',
        },
        events: [],
      } as unknown as AgentFlowRunSnapshot,
      {
        run: {
          runId: 'flow-2',
          parentSessionId: 'root-idle',
          status: 'completed',
        },
        events: [],
      } as unknown as AgentFlowRunSnapshot,
    ];
    agentFlowRuntime = {
      findAll: vi.fn().mockResolvedValue(flowSnapshots),
    };

    service = new SessionRuntimeWatchlistService(
      sessionsService as never,
      pipeline as never,
      toolDispatch as never,
      approvals as never,
      agentFlowRuntime as never,
    );
  });

  it('shares concurrent reads and refreshes after settlement', async () => {
    const [first, second] = await Promise.all([service.list(), service.list()]);
    expect(second).toEqual(first);
    expect(sessionsService.list).toHaveBeenCalledTimes(1);

    sessionsService.list.mockResolvedValue([]);
    await expect(service.list()).resolves.toEqual([]);
    expect(sessionsService.list).toHaveBeenCalledTimes(2);
  });

  it('returns only roots that still need runtime replay', async () => {
    await expect(service.list()).resolves.toEqual([
      { sessionId: 'root-active', reasons: ['active'] },
      { sessionId: 'root-budget', reasons: ['pending_budget'] },
      { sessionId: 'root-flow', reasons: ['agent_flow_live'] },
      { sessionId: 'root-pending', reasons: ['pending_confirmation'] },
    ]);
  });

  it('watches the architecture root when a child branch waits on a budget gate, so F5 replays it (T-43b)', async () => {
    approvals.getPendingApprovals.mockImplementation((sessionId: string) => (
      sessionId === 'flow-child' ? [{ requestId: 'budget-judge' }] : []
    ));
    agentFlowRuntime.findAll.mockResolvedValue([]);

    await expect(service.list()).resolves.toContainEqual({ sessionId: 'root-flow', reasons: ['pending_budget'] });
  });

  it('keeps multiple reasons for the same root without duplicating the root id', async () => {
    pipeline.getActiveSessionIds.mockReturnValue(new Set(['root-pending']));

    await expect(service.list()).resolves.toContainEqual({
      sessionId: 'root-pending',
      reasons: ['active', 'pending_confirmation'],
    });
  });

  it('includes recovered interrupted runs after backend restart without requiring an active slot', async () => {
    pipeline.getSessionStatusWithRun.mockImplementation((sessionId: string) => Promise.resolve({
      sessionId,
      active: false,
      queueLength: 0,
      ...(sessionId === 'root-retry' ? {
        run: {
          id: 'run-retry',
          sessionId,
          turnId: 'turn-retry',
          phase: 'llm_streaming',
          status: 'interrupted_needs_retry',
          retryCount: 0,
          safeResume: true,
          errorCode: 'BACKEND_RESTART',
          startedAt: 1,
          updatedAt: 2,
          lastHeartbeatAt: 2,
        },
      } : {}),
    }));

    await expect(service.list()).resolves.toContainEqual({
      sessionId: 'root-retry',
      reasons: ['run_recovery_required'],
    });
  });

  it('watches a durable human wait after restart even without in-memory confirmations', async () => {
    toolDispatch.getPendingConfirmations.mockReturnValue([]);
    pipeline.getActiveSessionIds.mockReturnValue(new Set());
    pipeline.getSessionStatusWithRun.mockImplementation((sessionId: string) => Promise.resolve({
      sessionId, active: false, queueLength: 0,
      ...(sessionId === 'child-pending' ? {
        run: { status: 'waiting_for_human', phase: 'tool_pending', safeResume: false },
      } : {}),
    }));

    await expect(service.list()).resolves.toContainEqual({
      sessionId: 'root-pending', reasons: ['pending_confirmation'],
    });
  });
});
