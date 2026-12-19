import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ROUTE_DECISION_FINALIZE_OPTION_ID, type ArchitectureExecutionEvent, type RouteDecisionOption, type RouteDecisionRequest } from '@kalio/types';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { RouteDecisionAnswerRegistry, type RouteDecisionAnswerResult } from '../hitl/route-decision-answer.registry';
import type { HitlRequestRow } from '../../database/schema';
import { ArchitectureRuntimeService } from './architecture-runtime.service';
import { ArchitectureRouteDecisionRecorder } from './architecture-route-decision-recorder.service';
import { routeDecisionResumeCursor } from './architecture-route-decision.utils';

interface RouteDecisionPayload {
  question: string; options: RouteDecisionOption[]; finalizeNodeId?: string; routerNodeId: string;
  routerLabel: string; architectureRunId: string; pauseSequence: number;
}

function parsePayload(row: HitlRequestRow): RouteDecisionPayload | undefined {
  const p = row.payload;
  const options = Array.isArray(p['options']) ? p['options'].filter((option): option is RouteDecisionOption =>
    !!option && typeof option === 'object' && typeof (option as RouteDecisionOption).id === 'string'
    && typeof (option as RouteDecisionOption).label === 'string') : [];
  if (typeof p['question'] !== 'string' || typeof p['routerNodeId'] !== 'string' || typeof p['architectureRunId'] !== 'string'
    || typeof p['pauseSequence'] !== 'number' || options.length === 0) return undefined;
  return {
    question: p['question'], options, routerNodeId: p['routerNodeId'], architectureRunId: p['architectureRunId'],
    pauseSequence: p['pauseSequence'], routerLabel: typeof p['routerLabel'] === 'string' ? p['routerLabel'] : p['routerNodeId'],
    ...(typeof p['finalizeNodeId'] === 'string' ? { finalizeNodeId: p['finalizeNodeId'] } : {}),
  };
}

/** Lists and answers router route decisions; an answer resumes the run at the chosen node (T-74). */
@Injectable()
export class ArchitectureRouteDecisionService implements OnModuleInit {
  private readonly logger = new Logger(ArchitectureRouteDecisionService.name);

  constructor(
    private readonly hitl: HitlRequestService,
    private readonly runtime: ArchitectureRuntimeService,
    private readonly recorder: ArchitectureRouteDecisionRecorder,
    @Optional() private readonly registry?: RouteDecisionAnswerRegistry,
  ) {}

  onModuleInit(): void {
    this.registry?.register((input) => this.answer(input.id, input.revision, input.optionId, input.source));
  }

  async listPending(sessionId?: string): Promise<RouteDecisionRequest[]> {
    const rows = await this.hitl.listPendingByKind('route_decision');
    const out: RouteDecisionRequest[] = [];
    for (const row of rows) {
      if (sessionId && row.sessionId !== sessionId) continue;
      const payload = parsePayload(row);
      if (!payload || !(await this.isLive(payload))) {
        await this.close(row, 'cancelled', { reason: 'stale' });
        continue;
      }
      out.push({
        id: row.id, sessionId: row.sessionId, architectureRunId: payload.architectureRunId, routerNodeId: payload.routerNodeId,
        routerLabel: payload.routerLabel, question: payload.question, options: payload.options, revision: row.revision,
        requestedAt: row.createdAt.getTime(),
      });
    }
    return out.sort((left, right) => left.requestedAt - right.requestedAt);
  }

  async answer(id: string, revision: number, optionId: string, source: string): Promise<RouteDecisionAnswerResult> {
    const row = await this.hitl.getById(id);
    if (!row || row.kind !== 'route_decision') return 'not_found';
    const payload = parsePayload(row);
    if (row.status !== 'pending' || row.revision !== revision || !payload) return 'stale';
    const option = payload.options.find((candidate) => candidate.id === optionId);
    const targetNodeId = optionId === ROUTE_DECISION_FINALIZE_OPTION_ID ? payload.finalizeNodeId : option?.id;
    if (!option || !targetNodeId) return 'invalid_option';
    const events = await this.runtime.getEventsDurable(payload.architectureRunId);
    if (!(await this.isLive(payload, events))) {
      await this.close(row, 'cancelled', { reason: 'stale' });
      return 'stale';
    }
    if (!(await this.hitl.resolve(row.id, row.revision, 'approved', { optionId, source }))) return 'stale';
    this.recorder.notifyChanged(row.id, row.sessionId, 'resolved');
    this.logger.log(`Route decision ${row.id} answered by ${source}: ${optionId} -> ${targetNodeId}`);
    this.runtime.resumeRun(payload.architectureRunId, {
      input: `Human routing decision at ${payload.routerLabel}: ${option.label}`,
      continuation: routeDecisionResumeCursor(events, payload.routerNodeId, targetNodeId),
    }).catch((error: unknown) => {
      this.logger.error(`Resume after route decision ${row.id} failed run=${payload.architectureRunId}: ${error instanceof Error ? error.message : String(error)}`);
    });
    return 'resumed';
  }

  /** Live while the run is still running and nothing but the router's own completion followed the pause. */
  private async isLive(payload: RouteDecisionPayload, known?: readonly ArchitectureExecutionEvent[]): Promise<boolean> {
    const run = await this.runtime.findRunDurable(payload.architectureRunId);
    if (!run || run.status !== 'running') return false;
    const events = known ?? await this.runtime.getEventsDurable(payload.architectureRunId);
    return !events.some((event) => event.sequence > payload.pauseSequence
      && !(event.type === 'node_completed' && event.nodeId === payload.routerNodeId));
  }

  private async close(row: HitlRequestRow, status: 'cancelled', outcome: Record<string, unknown>): Promise<void> {
    if (await this.hitl.resolve(row.id, row.revision, status, outcome)) this.recorder.notifyChanged(row.id, row.sessionId, 'resolved');
  }
}
