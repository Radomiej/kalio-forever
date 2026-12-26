import { Injectable, Logger, Optional } from '@nestjs/common';
import type { ArchitectureExecutionEvent, ArchitectureRun } from '@kalio/types';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { SessionEventsService } from '../chat/session-events.service';
import { routerHumanDecisionFromEvent } from './architecture-route-decision.utils';

export interface PausedArchitectureRun { run: ArchitectureRun; pauseSequence: number; routerNodeId: string }

/** Persists a router ask_human pause as a pending `route_decision` HITL row (T-74). */
@Injectable()
export class ArchitectureRouteDecisionRecorder {
  private readonly logger = new Logger(ArchitectureRouteDecisionRecorder.name);

  constructor(
    private readonly hitl: HitlRequestService,
    @Optional() private readonly sessionEvents?: SessionEventsService,
  ) {}

  /** Called for every live architecture event; only router pauses with options create a row. */
  onEvent(run: ArchitectureRun, event: ArchitectureExecutionEvent): void {
    const decision = routerHumanDecisionFromEvent(event);
    if (!decision || !event.nodeId) return;
    this.record(run, event, decision).catch((error: unknown) => {
      this.logger.error(`Route decision not recorded run=${run.id} event=${event.id}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** The run as it was when it paused for a decision that is still open; survives a restart. */
  async findPausedRun(runId: string): Promise<PausedArchitectureRun | null> {
    for (const row of await this.hitl.listPendingByKind('route_decision')) {
      const run = row.continuation?.['run'] as ArchitectureRun | undefined;
      const { pauseSequence, routerNodeId } = row.payload;
      if (row.runId === runId && run?.id === runId && typeof pauseSequence === 'number' && typeof routerNodeId === 'string') {
        return { run, pauseSequence, routerNodeId };
      }
    }
    return null;
  }

  notifyChanged(id: string, sessionId: string, status: 'pending' | 'resolved'): void {
    this.sessionEvents?.emitRuntimeEvent('hitl:route_decision_changed', { id, sessionId, status });
  }

  private async record(run: ArchitectureRun, event: ArchitectureExecutionEvent,
    decision: NonNullable<ReturnType<typeof routerHumanDecisionFromEvent>>): Promise<void> {
    const id = `route-${event.id}`;
    if (await this.hitl.getById(id)) return;
    const sessionId = run.rootSessionId ?? `arch-${run.id}-root`;
    const routerNodeId = event.nodeId as string;
    await this.hitl.create({
      id,
      kind: 'route_decision',
      sessionId,
      runId: run.id,
      payload: {
        question: decision.question,
        options: decision.options,
        ...(decision.finalizeNodeId ? { finalizeNodeId: decision.finalizeNodeId } : {}),
        routerNodeId,
        routerLabel: decision.routerLabel,
        architectureRunId: run.id,
        pauseEventId: event.id,
        pauseSequence: event.sequence,
      },
      // The audit log cannot rebuild these, and the answer may come after a restart.
      continuation: { kind: 'architecture_route_decision', run: { ...run } },
    });
    this.logger.log(`Route decision ${id} pending run=${run.id} router=${routerNodeId} options=${decision.options.length}`);
    this.notifyChanged(id, sessionId, 'pending');
  }
}
