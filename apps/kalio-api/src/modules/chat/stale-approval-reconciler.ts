import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { StaleApprovalSweepInput, StaleApprovalSweepResult } from '../../database/hitl-approval-stale-sweep';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { NativeApprovalService } from '../agent-runtime/native-approval.service';
import type { EmitFn } from './interfaces/stream-context.interface';
import { RunJournalService } from './run-journal.service';
import { RuntimeAuditLogger } from './runtime-audit-logger.service';
import { ToolDispatchService } from './tool-dispatch.service';

export const STALE_APPROVAL_MESSAGE = 'This approval belongs to a run that is no longer waiting, so nothing was run. Start a new message to try again.';

/**
 * T-27 chat-side orchestration (docs/spec/hitl-stale-approvals.md §5): collects live waiter ids,
 * runs the database sweep at its defined points and reports what it closed. The rule itself lives
 * in database/hitl-approval-staleness.ts.
 */
@Injectable()
export class StaleApprovalReconciler implements OnModuleInit {
  private readonly logger = new Logger(StaleApprovalReconciler.name);
  private readonly reportedProtected = new Set<string>();

  constructor(
    private readonly hitlRequests: HitlRequestService,
    private readonly runJournal: RunJournalService,
    private readonly runtimeAudit: RuntimeAuditLogger,
    @Optional() private readonly toolDispatch?: ToolDispatchService,
    @Optional() private readonly nativeApprovals?: NativeApprovalService,
  ) {}

  /**
   * Bootstrap sweep (J6). Nest finishes every onModuleInit before any onApplicationBootstrap, so this
   * always precedes ChildExecutionContinuationService; journal restart recovery is awaited first.
   */
  async onModuleInit(): Promise<void> {
    await this.runJournal.ensureRecovered();
    const result = this.hitlRequests.reconcileStalePendingApprovals({ mode: 'bootstrap' });
    const counts: Record<string, number> = {};
    result.closed.forEach(close => { counts[close.code] = (counts[close.code] ?? 0) + 1; });
    if (result.closed.length > 0) {
      this.logger.warn(`Closed ${result.closed.length} stale pending approval(s) at bootstrap: ${JSON.stringify(counts)}`);
      await this.audit({ eventName: 'hitl.approval.stale_bootstrap', data: { counts, interruptedRuns: result.interruptedRunIds.length } });
    }
    await this.report(result);
  }

  liveWaiterIds(sessionId: string): Set<string> {
    return new Set([
      ...(this.toolDispatch?.getPendingConfirmations(sessionId) ?? []),
      ...(this.nativeApprovals?.getPending(sessionId) ?? []),
    ].map(request => request.requestId));
  }

  /** Admission and Stop sweeps for one session; emits `replay_stale` per closed row when an emitter is given. */
  async reconcileSession(sessionId: string, input: { mode: Exclude<StaleApprovalSweepInput['mode'], 'bootstrap'>;
    heldTurnIds?: ReadonlySet<string>; emit?: EmitFn }): Promise<StaleApprovalSweepResult> {
    const result = this.hitlRequests.reconcileStalePendingApprovals({
      mode: input.mode, sessionId, liveWaiterIds: this.liveWaiterIds(sessionId), heldTurnIds: input.heldTurnIds,
    });
    for (const close of result.closed) {
      input.emit?.('tool:confirmation_invalidated', {
        requestId: close.requestId, sessionId: close.sessionId, reason: 'replay_stale', message: STALE_APPROVAL_MESSAGE,
      });
      await this.audit({ eventName: 'hitl.approval.stale_closed', sessionId: close.sessionId, runId: close.runId ?? undefined,
        data: { requestId: close.requestId, staleCode: close.code, trigger: input.mode } });
    }
    await this.report(result);
    return result;
  }

  /** Q1 (D-39): protected goal rows are reported once per boot and left pending. */
  private async report(result: StaleApprovalSweepResult): Promise<void> {
    for (const row of result.protectedStale) {
      if (this.reportedProtected.has(row.requestId)) continue;
      this.reportedProtected.add(row.requestId);
      await this.audit({ eventName: 'hitl.approval.stale_protected', sessionId: row.sessionId, runId: row.runId ?? undefined,
        data: { requestId: row.requestId, staleCode: row.code } });
    }
  }

  private async audit(event: Parameters<RuntimeAuditLogger['log']>[0]): Promise<void> {
    try {
      await this.runtimeAudit.log(event);
    } catch (error: unknown) {
      // The sweep already committed; a lost audit row must not fail admission, Stop or boot.
      this.logger.error(`Stale approval audit failed (${event.eventName}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
