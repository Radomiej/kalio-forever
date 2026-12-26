import type { ArchitectureExecutionEvent, ArchitectureRun, WorkflowFailure } from '@kalio/types';
import type { SessionRuntimeStopService } from '../chat/session-runtime-stop.service';
import type { ArchitectureRegistryService } from './architecture-registry.service';
import type { ArchitectureRuntimeAuditRecovery } from './architecture-runtime-audit-recovery.service';
import type { ArchitectureRuntimeAuditWriter } from './architecture-runtime-audit.service';
import type { ArchitectureRuntimeChatProjectionService } from './architecture-runtime-chat-projection.service';
import type { ArchitectureRouteDecisionRecorder } from './architecture-route-decision-recorder.service';
import { hasNoStepInFlight, isLatestRouterPause } from './architecture-route-decision.utils';

/** Reconcile only audit-owned runs. In-process runs retain their runtime lifecycle. */
export class ArchitectureInterruptedRunRecovery {
  private readonly pending = new Map<string, Promise<ArchitectureRun | null>>();

  constructor(
    private readonly auditRecovery: ArchitectureRuntimeAuditRecovery,
    private readonly registry: ArchitectureRegistryService,
    private readonly auditWriter: ArchitectureRuntimeAuditWriter,
    private readonly chatProjection: ArchitectureRuntimeChatProjectionService,
    private readonly sessionStop?: Pick<SessionRuntimeStopService, 'stopSessionTrees'>,
    private readonly paused?: {
      decisions?: Pick<ArchitectureRouteDecisionRecorder, 'findPausedRun'>;
      /** Hands a run that only waits for a decision back to the runtime, as before the restart. */
      adopt: (run: ArchitectureRun, events: ArchitectureExecutionEvent[]) => void;
    },
  ) {}

  find(id: string, findLive: () => ArchitectureRun | null): Promise<ArchitectureRun | null> {
    const live = findLive();
    if (live) return Promise.resolve(live);
    const pending = this.pending.get(id);
    if (pending) return pending;
    const recovery = this.recover(id, findLive).finally(() => this.pending.delete(id));
    this.pending.set(id, recovery);
    return recovery;
  }

  private async recover(id: string, findLive: () => ArchitectureRun | null): Promise<ArchitectureRun | null> {
    const run = await this.auditRecovery.reconstructRun(id);
    const live = findLive();
    if (live) return live;
    if (!run || (run.status !== 'running' && run.status !== 'queued')) return run;
    const schema = this.registry.findOne(run.schemaId);
    if (!schema) throw new Error('Architecture schema unavailable for interrupted run recovery.');
    const events = await this.auditRecovery.reconstructEvents(id);
    const waiting = run.status === 'running' ? await this.paused?.decisions?.findPausedRun(id) : null;
    const liveMeanwhile = findLive();
    if (liveMeanwhile) return liveMeanwhile;
    if (waiting && isLatestRouterPause(events, waiting.pauseSequence, waiting.routerNodeId)
      && hasNoStepInFlight(events, waiting.routerNodeId)) {
      const restored: ArchitectureRun = { ...waiting.run, ...run, context: waiting.run.context, slotOverrides: waiting.run.slotOverrides };
      this.paused?.adopt(restored, events);
      return restored;
    }
    const sessionIds = [...new Set([run.rootSessionId, ...Object.values(run.branchSessionIds ?? {})]
      .filter((sessionId): sessionId is string => !!sessionId))];
    if (sessionIds.length > 0) {
      if (!this.sessionStop) throw new Error('Session cleanup unavailable for interrupted architecture run.');
      await this.sessionStop.stopSessionTrees(sessionIds);
    }
    const now = Date.now();
    const failure: WorkflowFailure = {
      code: 'ARCHITECTURE_RUN_INTERRUPTED', source: 'architecture-runtime', retryable: false,
      message: 'API restarted while the architecture run was in flight. Its executor no longer exists; the run was interrupted.',
    };
    const interrupted: ArchitectureRun = { ...run, status: 'failed', reasonCode: 'runtime_missing',
      errorCode: failure.code, failure, updatedAt: now, completedAt: now };
    const event: ArchitectureExecutionEvent = {
      id: `${id}:interrupted`, runId: id, sequence: Math.max(0, ...events.map(row => row.sequence)) + 1,
      type: 'router_decision', lifecycle: 'failed', status: 'failed', reasonCode: 'runtime_missing',
      errorCode: failure.code, failure, message: failure.message, createdAt: now,
    };
    // Required ACK prevents a successful read from advertising an unpersisted terminal state.
    await this.auditWriter.logRouteDecisionRequired(schema, interrupted, event, event.id);
    const durable = await this.auditRecovery.reconstructRun(id);
    if (!durable || durable.status !== 'failed') throw new Error('Interrupted architecture run readback failed.');
    await this.chatProjection.persistParentSafely(schema, durable, [...events, event]);
    return durable;
  }
}
