import { Injectable, Logger, Optional } from '@nestjs/common';
import { nanoid } from 'nanoid';
import type {
  AgentBudgetApprovalDecision,
  AgentBudgetApprovalInvalidated,
  AgentBudgetApprovalRequest,
  SessionRuntimeKind,
} from '@kalio/types';
import type { StreamContext } from './interfaces/stream-context.interface';
import { RuntimeAuditLogger, type RuntimeAuditStatus } from './runtime-audit-logger.service';
import { createWorkflowError } from '../../common/utils/workflow-error.util';

/** T-43b: an unanswered sub-agent budget gate blocks the agent after this long. */
export const AGENT_BUDGET_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;
const TIMED_OUT_REQUEST_MEMORY = 200;

type BudgetGateOutcome = 'granted' | 'denied' | 'aborted' | 'timed_out';

interface PendingBudgetApproval {
  sessionId: string;
  payload: AgentBudgetApprovalRequest;
  emit: StreamContext['emit'];
  resolve: (limit: number | null) => void;
  synthetic?: boolean;
  runId?: string;
}

@Injectable()
export class AgentBudgetApprovalService {
  private readonly logger = new Logger(AgentBudgetApprovalService.name);
  private readonly pending = new Map<string, PendingBudgetApproval>();
  /** requestId -> sessionId of gates that timed out, so a late click is reported, not applied. */
  private readonly timedOut = new Map<string, string>();

  constructor(@Optional() private readonly runtimeAudit?: RuntimeAuditLogger) {}

  async requestAdditionalBudget(
    ctx: StreamContext,
    input: {
      currentLimit: number;
      usedIterations: number;
      personaId?: string;
      runtimeKind: Extract<SessionRuntimeKind, 'chat' | 'subagent' | 'agent-flow-branch'>;
      nodeId?: string;
      roleSlotId?: string;
      requestedBy?: string;
      runId?: string;
      /** Omit to wait until a decision or abort (main chat). */
      timeoutMs?: number;
    },
  ): Promise<number | null> {
    const requestId = nanoid();
    const payload: AgentBudgetApprovalRequest = {
      requestId,
      sessionId: ctx.sessionId,
      turnId: ctx.turnId,
      promptMessageId: ctx.promptMessageId,
      scope: input.runtimeKind,
      usedIterations: input.usedIterations,
      currentLimit: input.currentLimit,
      suggestedNextLimit: Math.min(1000, input.currentLimit + 10),
      personaId: input.personaId,
      nodeId: input.nodeId,
      roleSlotId: input.roleSlotId,
      requestedBy: input.requestedBy,
      agentRun: ctx.agentRun,
    };

    this.logger.warn(`Budget extension requested session=${ctx.sessionId} node=${input.nodeId ?? '-'} `
      + `iterations=${input.usedIterations}/${input.currentLimit} timeoutMs=${input.timeoutMs ?? 'none'} request=${requestId}`);
    this.audit('agent.budget.requested', payload, input.runId, 'waiting_for_human', {
      runtimeKind: input.runtimeKind, timeoutMs: input.timeoutMs,
    });

    return new Promise<number | null>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        ctx.abortSignal?.removeEventListener('abort', handleAbort);
      };
      const handleAbort = () => {
        const pending = this.pending.get(requestId);
        if (!pending) {
          return;
        }
        this.pending.delete(requestId);
        cleanup();
        this.emitInvalidated(pending, { reason: 'aborted' });
        this.auditOutcome(pending, 'aborted');
        resolve(null);
      };
      const handleTimeout = (timeoutMs: number) => {
        const pending = this.pending.get(requestId);
        if (!pending) {
          return;
        }
        this.pending.delete(requestId);
        cleanup();
        this.rememberTimedOut(requestId, ctx.sessionId);
        // The shared invalidation contract has no timed_out reason; audit carries the precise outcome.
        this.emitInvalidated(pending, { reason: 'cancelled' });
        const message = `Budget extension was not answered within ${formatWait(timeoutMs)}; `
          + `the agent stopped at ${input.usedIterations}/${input.currentLimit} tool iterations.`;
        this.logger.warn(`${message} session=${ctx.sessionId} request=${requestId}`);
        this.auditOutcome(pending, 'timed_out', { timeoutMs });
        reject(createWorkflowError('TIMEOUT', message, { source: 'agent-budget-approval', retryable: false }));
      };

      this.pending.set(requestId, {
        sessionId: ctx.sessionId,
        payload,
        emit: ctx.emit,
        resolve: (limit) => {
          cleanup();
          resolve(limit);
        },
        synthetic: false,
        runId: input.runId,
      });

      if (ctx.abortSignal?.aborted) {
        handleAbort();
        return;
      }
      ctx.abortSignal?.addEventListener('abort', handleAbort, { once: true });
      if (input.timeoutMs !== undefined) {
        const timeoutMs = input.timeoutMs;
        timer = setTimeout(() => handleTimeout(timeoutMs), timeoutMs);
        timer.unref?.();
      }
      ctx.emit('agent:budget_required', payload);
    });
  }

  resolveApproval(requestId: string, sessionId: string, decision: AgentBudgetApprovalDecision): 'resolved' | 'not_found' | 'session_mismatch' {
    const pending = this.pending.get(requestId);
    if (!pending) {
      if (this.timedOut.get(requestId) === sessionId) {
        this.logger.warn(`Ignoring late budget decision ${decision} for ${requestId}: the gate already timed out`);
        this.audit('agent.budget.late_decision_ignored', { requestId, sessionId }, undefined, 'cancelled', {
          requestId, decision, previousOutcome: 'timed_out',
        });
      }
      return 'not_found';
    }
    if (pending.sessionId !== sessionId) {
      this.logger.warn(`Ignoring budget approval ${requestId}: session mismatch (${sessionId} !== ${pending.sessionId})`);
      return 'session_mismatch';
    }

    this.pending.delete(requestId);
    const approvedLimit = nextApprovedLimit(pending.payload.currentLimit, decision);
    this.emitInvalidated(pending, {
      reason: decision === 'block' ? 'cancelled' : 'approved',
      decision,
      approvedLimit: approvedLimit ?? undefined,
    });
    if (!pending.synthetic) {
      this.auditOutcome(pending, approvedLimit === null ? 'denied' : 'granted', {
        decision, ...(approvedLimit !== null ? { approvedLimit } : {}),
      });
    }
    pending.resolve(approvedLimit);
    return 'resolved';
  }

  getPendingApprovals(sessionId: string): AgentBudgetApprovalRequest[] {
    return [...this.pending.values()]
      .filter((pending) => pending.sessionId === sessionId)
      .map((pending) => pending.payload);
  }

  isSyntheticPendingApproval(requestId: string, sessionId?: string): boolean {
    const pending = this.pending.get(requestId);
    if (!pending) {
      return false;
    }
    if (sessionId && pending.sessionId !== sessionId) {
      return false;
    }
    return pending.synthetic === true;
  }

  seedPendingApproval(payload: AgentBudgetApprovalRequest): void {
    this.pending.set(payload.requestId, {
      sessionId: payload.sessionId,
      payload,
      emit: () => undefined,
      resolve: () => undefined,
      synthetic: true,
    });
  }

  dropPendingApproval(requestId: string, sessionId?: string): 'removed' | 'not_found' | 'session_mismatch' {
    const pending = this.pending.get(requestId);
    if (!pending) {
      return 'not_found';
    }
    if (sessionId && pending.sessionId !== sessionId) {
      return 'session_mismatch';
    }

    this.pending.delete(requestId);
    return 'removed';
  }

  private rememberTimedOut(requestId: string, sessionId: string): void {
    this.timedOut.set(requestId, sessionId);
    if (this.timedOut.size > TIMED_OUT_REQUEST_MEMORY) {
      const oldest = this.timedOut.keys().next().value;
      if (oldest !== undefined) this.timedOut.delete(oldest);
    }
  }

  private auditOutcome(pending: PendingBudgetApproval, outcome: BudgetGateOutcome, extra: Record<string, unknown> = {}): void {
    const status: RuntimeAuditStatus = outcome === 'granted' ? 'running' : outcome === 'timed_out' ? 'failed' : 'cancelled';
    if (outcome !== 'granted') {
      this.logger.warn(`Budget extension ${outcome} session=${pending.sessionId} request=${pending.payload.requestId}`);
    }
    this.audit('agent.budget.resolved', pending.payload, pending.runId, status, { outcome, ...extra });
  }

  private audit(
    eventName: string,
    payload: Pick<AgentBudgetApprovalRequest, 'requestId' | 'sessionId'> & Partial<AgentBudgetApprovalRequest>,
    runId: string | undefined,
    status: RuntimeAuditStatus,
    data: Record<string, unknown>,
  ): void {
    void this.runtimeAudit?.log({
      eventName,
      sessionId: payload.sessionId,
      runId,
      nodeId: payload.nodeId,
      turnId: payload.turnId,
      status,
      data: {
        requestId: payload.requestId,
        usedIterations: payload.usedIterations,
        currentLimit: payload.currentLimit,
        roleSlotId: payload.roleSlotId,
        personaId: payload.personaId,
        ...data,
      },
    })?.catch((error: unknown) => {
      this.logger.warn(`Budget gate audit ${eventName} failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private emitInvalidated(
    pending: PendingBudgetApproval,
    patch: Omit<AgentBudgetApprovalInvalidated, 'requestId' | 'sessionId' | 'agentRun'>,
  ): void {
    // Runs inside abort listeners and timers: a throwing run emitter (e.g. a stopped architecture run) must not escape
    // as an uncaught exception, which crashes the process. The gate still settles; the audit records the outcome.
    try {
      pending.emit('agent:budget_invalidated', {
        requestId: pending.payload.requestId,
        sessionId: pending.payload.sessionId,
        agentRun: pending.payload.agentRun,
        ...patch,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Could not emit agent:budget_invalidated session=${pending.sessionId} `
        + `request=${pending.payload.requestId}: ${message}`);
    }
  }
}

function formatWait(ms: number): string {
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`;
}

function nextApprovedLimit(currentLimit: number, decision: AgentBudgetApprovalDecision): number | null {
  switch (decision) {
    case 'allow_one':
      return currentLimit + 1;
    case 'allow_ten':
      return currentLimit + 10;
    case 'allow_unlimited':
      return 1000;
    case 'block':
    default:
      return null;
  }
}
