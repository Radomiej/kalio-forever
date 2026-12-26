import { createHash } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { nanoid } from 'nanoid';
import type {
  ChatRemoteSupervisionPort, RemoteSupervisionApproval, RemoteSupervisionDecision,
  RemoteSupervisionDecisionResult, RemoteSupervisionSessionSummary, ChatRemoteSupervisionSession,
} from '@kalio/types';
import { SessionsService } from './sessions.service';
import { ActiveSessionRegistry } from './active-session-registry.service';
import { ToolDispatchService } from './tool-dispatch.service';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { RouteDecisionAnswerRegistry } from '../hitl/route-decision-answer.registry';
import { NativeApprovalService } from '../agent-runtime/native-approval.service';
import { SessionPipelineService } from './session-pipeline.service';
import type { EmitFn } from './interfaces/stream-context.interface';
import { ChatGateway } from './chat.gateway';
import { ApprovalAfterRestartService } from './approval-after-restart.service';
import { RunJournalService } from './run-journal.service';
import { isWorkflowChildRuntimeContext } from '../../common/utils/workflow-child-session.util';

/** chat:error codes the pipeline emits when it refuses a prompt at admission (see SessionPipelineService.submit). */
const ADMISSION_REJECTION_CODES = new Set(['QUEUE_FULL', 'QUEUE_DROPPED', 'RUNTIME_PERSISTENCE_FAILED']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (!isRecord(value)) return JSON.stringify(value) ?? 'null';
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
}
function sanitized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitized);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key, /(api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|credential)/i.test(key) ? '[redacted]' : sanitized(entry),
  ]));
}
/** A decision needs the full arguments on screen; larger ones are shown shortened and decided in Kalio. */
const MAX_REMOTE_ARGS_BYTES = 32_768;
function shortened(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).slice(0, 20).map(([key, value]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
    return [key.slice(0, 100), text.length > 1_000 ? `${text.slice(0, 1_000).replace(/[\uD800-\uDBFF]$/, '')}…` : value];
  }));
}
function sha256(value: unknown): string {
  return createHash('sha256').update(stable(value), 'utf8').digest('hex');
}
/** T-74: a router decision for Kalio Remote; the phone answers with approve + optionId. */
function routeDecisionApproval(row: { id: string; sessionId: string; createdAt: Date }, payload: Record<string, unknown>,
  revision: string): RemoteSupervisionApproval {
  const options = Array.isArray(payload['options']) ? payload['options'].flatMap((option) => isRecord(option)
    && typeof option['id'] === 'string' && typeof option['label'] === 'string' ? [{ id: option['id'], label: option['label'] }] : []) : [];
  return {
    id: row.id, sessionId: row.sessionId, toolName: typeof payload['routerLabel'] === 'string' ? payload['routerLabel'] : 'route_decision',
    args: {}, requestedAt: row.createdAt.getTime(), revision, argsSha256: sha256({}), kind: 'route_decision',
    decisionAvailable: options.length > 0, question: typeof payload['question'] === 'string' ? payload['question'] : '', options,
  };
}

function requestRevision(row: { id: string; sessionId: string; turnId: string | null; toolCallId: string | null;
  runId: string | null; revision: number; continuation: Record<string, unknown> | null;
  payload: Record<string, unknown> | null; createdAt: Date }): string {
  const payload = row.payload ?? {};
  return sha256({ ...row, payload, requestedAt: row.createdAt.getTime() });
}
function summary(session: Awaited<ReturnType<SessionsService['list']>>[number], active: ActiveSessionRegistry): RemoteSupervisionSessionSummary {
  return {
    id: session.id,
    title: session.title,
    updatedAt: session.updatedAt,
    ...(session.projectId ? { projectId: session.projectId } : {}),
    personaId: session.personaId,
    active: active.isActive(session.id),
    ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}),
  };
}
function architectureRunIds(value: unknown): string[] {
  if (!isRecord(value)) return [];
  const architecture = value['architectureContext'];
  if (!isRecord(architecture)) return [];
  const ids = [architecture['architectureRunId']];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
}

@Injectable()
export class RemoteSupervisionChatAdapter implements ChatRemoteSupervisionPort {
  private readonly logger = new Logger(RemoteSupervisionChatAdapter.name);

  constructor(
    private readonly sessions: SessionsService,
    private readonly active: ActiveSessionRegistry,
    private readonly hitl: HitlRequestService,
    private readonly dispatch: ToolDispatchService,
    private readonly nativeApprovals: NativeApprovalService,
    private readonly pipeline: SessionPipelineService,
    @Optional() private readonly gateway?: ChatGateway,
    @Optional() private readonly routeDecisions?: RouteDecisionAnswerRegistry,
    @Optional() private readonly afterRestart?: ApprovalAfterRestartService,
    @Optional() private readonly journal?: RunJournalService,
  ) {}

  /**
   * Same admission path as the web gateway's chat:send (queueing, HITL and persistence unchanged).
   * Turn events are broadcast to web sockets subscribed to the session, so an open web view stays live.
   * Resolves once the pipeline admits or refuses the prompt (its first emit), never after the whole turn.
   */
  async submitPrompt(input: { sessionId: string; content: string }): Promise<'accepted' | 'session_not_found' | 'session_busy'> {
    const session = await this.sessions.get(input.sessionId).catch((error: unknown) => {
      if (error instanceof Error && 'status' in error && error.status === 404) return null;
      throw error;
    });
    if (!session) return 'session_not_found';
    if (isWorkflowChildRuntimeContext(session.runtimeContext)) { // T-17: not a prompt target; the result union is frozen in @kalio/types.
      this.logger.warn(`Remote prompt refused for workflow child session ${session.id}`);
      return 'session_not_found';
    }
    return new Promise((resolve) => {
      let settled = false;
      const settle = (result: 'accepted' | 'session_busy') => { if (!settled) { settled = true; resolve(result); } };
      const send: EmitFn = (event, data) => {
        this.gateway?.emitSessionEvent(session.id, event, data);
        const code = typeof data === 'object' && data !== null && 'code' in data ? String(data.code) : '';
        settle(event === 'chat:error' && ADMISSION_REJECTION_CODES.has(code) ? 'session_busy' : 'accepted');
      };
      this.pipeline.submit({ sessionId: session.id, content: input.content, personaId: session.personaId,
        clientMessageId: nanoid() }, send).then(() => settle('accepted'), (error: unknown) => {
        this.logger.error(`Remote prompt submission failed session=${session.id}: ${error instanceof Error ? error.message : 'unknown error'}`);
        settle('session_busy');
      });
    });
  }

  async snapshot(): Promise<{ sessions: RemoteSupervisionSessionSummary[]; approvals: RemoteSupervisionApproval[] }> {
    const sessions = await this.sessions.list({ limit: 500 });
    const projected = sessions.map((session) => summary(session, this.active));
    const pending = await this.hitl.listPendingForSessions(sessions.map((session) => session.id));
    const approvals = pending.flatMap((row) => this.approval(row));
    return { sessions: projected, approvals };
  }

  async session(sessionId: string): Promise<ChatRemoteSupervisionSession | null> {
    const session = await this.sessions.get(sessionId).catch((error: unknown) => {
      if (error instanceof Error && 'status' in error && error.status === 404) return null;
      throw error;
    });
    if (!session) return null;
    const messages = await this.sessions.getMessages(sessionId);
    const safeMessages = messages.map((message) => ({
      id: message.id,
      sessionId: message.sessionId,
      role: message.role,
      content: message.content,
      createdAt: message.createdAt,
      ...(message.turnId ? { turnId: message.turnId } : {}),
    }));
    const failure = this.active.isActive(sessionId) ? null : await this.failure(sessionId);
    return {
      session: summary(session, this.active),
      messages: failure ? [...safeMessages, failure] : safeMessages,
      architectureRunIds: architectureRunIds(session.runtimeContext),
    };
  }

  /** A failed turn stores no message, so without this line the phone would show a question and then silence. */
  private async failure(sessionId: string): Promise<ChatRemoteSupervisionSession['messages'][number] | null> {
    const run = await this.journal?.getLatestForSession(sessionId);
    if (!run || (run.status !== 'failed' && run.status !== 'interrupted_needs_retry')) return null;
    const reason = run.errorMessage?.trim().slice(0, 500);
    return { id: `run-failure:${run.id}`, sessionId, role: 'system', createdAt: run.updatedAt,
      content: `${run.status === 'failed' ? 'The last reply failed' : 'The last reply was interrupted'}${reason ? `: ${reason}` : '.'}` };
  }

  async decide(input: RemoteSupervisionDecision): Promise<RemoteSupervisionDecisionResult> {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(input.deviceId)) return { status: 'rejected' };
    const row = await this.hitl.getById(input.approvalId);
    const approval = row ? this.approval(row)[0] : undefined;
    if (!row || !approval || !approval.decisionAvailable || row.status !== 'pending'
      || approval.revision !== input.revision || approval.argsSha256 !== input.argsSha256) {
      return { status: 'stale' };
    }
    if (input.decision === 'approve' && isRecord(row.continuation)
      && Object.hasOwn(row.continuation, 'hostConfirmationRequirement')) {
      return { status: 'rejected' };
    }
    const remoteReason = `Remote device ${input.deviceId}`;
    if (row.kind === 'route_decision') {
      // T-74: a router decision is answered by picking one option; deny is not a choice.
      if (input.decision !== 'approve' || !input.optionId || !this.routeDecisions) return { status: 'rejected' };
      const result = await this.routeDecisions.answer({ id: row.id, revision: row.revision, optionId: input.optionId, source: remoteReason });
      return result === 'resumed' ? { status: 'settled' } : result === 'stale' ? { status: 'stale' } : { status: 'rejected' };
    }
    const nativeApproval = isRecord(row.payload) && row.payload['nativeApproval'] === true
      && row.kind === 'tool_confirmation' && isRecord(row.continuation)
      && row.continuation['kind'] === 'codex_native_approval';
    if (nativeApproval) {
      const settled = await this.nativeApprovals.resolve(row.id, row.sessionId,
        input.decision === 'approve' ? 'accept' : 'decline', remoteReason);
      return { status: settled ? 'settled' : 'stale' };
    }
    const status = input.decision === 'approve'
      ? await this.dispatch.resolveConfirmation(row.id, row.sessionId, remoteReason)
      : await this.dispatch.cancelConfirmation(row.id, row.sessionId, remoteReason);
    const settled = status === 'resolved' || status === 'rejected' || (status === 'not_found'
      && await this.afterRestart?.decide(row.id, input.decision === 'approve' ? 'approve' : 'cancel', remoteReason));
    return { status: settled ? 'settled' : 'stale' };
  }

  private approval(row: Awaited<ReturnType<HitlRequestService['getById']>> extends infer R ? Exclude<R, null> : never): RemoteSupervisionApproval[] {
    if (row.status !== 'pending' || !['tool_confirmation', 'raapp_native', 'tool_budget', 'route_decision'].includes(row.kind)) return [];
    const payload = isRecord(row.payload) ? row.payload : {};
    if (row.kind === 'route_decision') return [routeDecisionApproval(row, payload, requestRevision(row))];
    const args = isRecord(payload['args']) ? payload['args'] : {};
    const visibleArgs = sanitized(args) as Record<string, unknown>;
    const tooLarge = Buffer.byteLength(JSON.stringify(visibleArgs), 'utf8') > MAX_REMOTE_ARGS_BYTES;
    const toolName = typeof payload['toolName'] === 'string' ? payload['toolName'] : row.kind;
    const hostOnly = isRecord(row.continuation) && Object.hasOwn(row.continuation, 'hostConfirmationRequirement');
    const nativeMarker = payload['nativeApproval'] === true || (isRecord(row.continuation)
      && row.continuation['kind'] === 'codex_native_approval');
    const nativeCodex = row.kind === 'tool_confirmation' && payload['nativeApproval'] === true
      && isRecord(row.continuation) && row.continuation['kind'] === 'codex_native_approval';
    const decisionAvailable = !tooLarge && ((row.kind === 'tool_confirmation' && !hostOnly && !nativeMarker) || nativeCodex);
    return [{
      id: row.id, sessionId: row.sessionId, toolName, args: tooLarge ? shortened(visibleArgs) : visibleArgs, requestedAt: row.createdAt.getTime(),
      revision: requestRevision(row), argsSha256: sha256(args), kind: nativeCodex ? 'native_approval' : row.kind,
      decisionAvailable, ...(decisionAvailable ? {} : { availabilityReason: 'desktop_only' as const }),
    }];
  }
}
