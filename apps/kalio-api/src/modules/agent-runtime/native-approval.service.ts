import { Injectable, Logger } from '@nestjs/common';
import { nanoid } from 'nanoid';
import type { ToolConfirmationInvalidated, ToolConfirmationRequest } from '@kalio/types';

export type NativeApprovalDecision = 'accept' | 'decline' | 'cancel';
type NativeApprovalEvent = 'tool:confirmation_required' | 'tool:confirmation_invalidated';
type NativeApprovalEmit = (
  event: NativeApprovalEvent,
  data: ToolConfirmationRequest | ToolConfirmationInvalidated,
) => void;

interface PersistedNativeApproval {
  create(input: {
    id: string;
    sessionId: string;
    turnId?: string;
    runId?: string;
    toolCallId: string;
    payload: Record<string, unknown>;
  }): Promise<number | undefined>;
  resolve(id: string, revision: number, status: 'approved' | 'cancelled', outcome?: Record<string, unknown>): Promise<boolean>;
}

export interface NativeApprovalRequestInput {
  sessionId: string;
  turnId?: string;
  runId?: string;
  method: string;
  params: Record<string, unknown>;
  emit: NativeApprovalEmit;
  abortSignal?: AbortSignal;
  persistence?: PersistedNativeApproval;
  /** Host-supplied policy, never populated from provider parameters. */
  evaluatePolicy?: (request: { method: string; params: Record<string, unknown> }) => Promise<{ status: 'manual' | 'rejected'; reason?: string }>;
  onAudit?: (event: {
    eventName: string;
    status: 'waiting_for_human' | 'completed' | 'cancelled';
    requestId: string;
    method: string;
  }) => Promise<void> | void;
}

interface PendingNativeApproval {
  request: ToolConfirmationRequest;
  sessionId: string;
  emit: NativeApprovalEmit;
  resolve: (decision: NativeApprovalDecision) => void;
  persistence?: PersistedNativeApproval;
  revision?: number;
  abortSignal?: AbortSignal;
  abortHandler: () => void;
  evaluatePolicy?: NativeApprovalRequestInput['evaluatePolicy'];
  settling?: boolean;
}

/** Bridges Codex native approval requests into Kalio's existing HITL surface. */
@Injectable()
export class NativeApprovalService {
  private readonly logger = new Logger(NativeApprovalService.name);
  private readonly pending = new Map<string, PendingNativeApproval>();

  async request(input: NativeApprovalRequestInput): Promise<NativeApprovalDecision> {
    if (input.abortSignal?.aborted) return 'cancel';
    const params = structuredClone(input.params);
    if (input.method.startsWith('item/') && !input.evaluatePolicy) return 'decline';
    if (input.evaluatePolicy) {
      const policy = await this.evaluate(input.evaluatePolicy, input.method, params);
      if (input.abortSignal?.aborted) return 'cancel';
      if (policy.status === 'rejected') return 'decline';
    }
    const requestId = nanoid();
    const toolCallId = `codex-native:${requestId}`;
    const request: ToolConfirmationRequest = {
      requestId,
      toolCallId,
      sessionId: input.sessionId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      toolName: `codex_native:${input.method}`,
      args: {
        method: input.method,
        params,
      },
      timeoutMs: 0,
    };

    const revision = await input.persistence?.create({
      id: requestId,
      sessionId: input.sessionId,
      turnId: input.turnId,
      runId: input.runId,
      toolCallId,
      payload: {
        toolName: request.toolName,
        args: request.args,
        nativeApproval: true,
        nativeMethod: input.method,
      },
    });
    if (input.abortSignal?.aborted) {
      if (input.persistence && revision !== undefined) await input.persistence.resolve(requestId, revision, 'cancelled');
      return 'cancel';
    }

    let resolve!: (decision: NativeApprovalDecision) => void;
    const promise = new Promise<NativeApprovalDecision>((resolvePromise) => {
      resolve = resolvePromise;
    });
    const abortHandler = (): void => {
      void this.resolve(requestId, input.sessionId, 'cancel', 'Native approval aborted with the turn.');
    };
    const pending: PendingNativeApproval = {
      request,
      sessionId: input.sessionId,
      emit: input.emit,
      resolve,
      persistence: input.persistence,
      revision,
      abortSignal: input.abortSignal,
      abortHandler,
      evaluatePolicy: input.evaluatePolicy,
    };
    this.pending.set(requestId, pending);
    input.abortSignal?.addEventListener('abort', abortHandler, { once: true });
    await input.onAudit?.({
      eventName: 'codex.native_approval.requested',
      status: 'waiting_for_human',
      requestId,
      method: input.method,
    });
    if (input.abortSignal?.aborted) await this.resolve(requestId, input.sessionId, 'cancel');
    else if (this.pending.has(requestId)) input.emit('tool:confirmation_required', request);
    return promise;
  }

  async resolve(
    requestId: string,
    sessionId: string,
    decision: NativeApprovalDecision,
    message?: string,
  ): Promise<boolean> {
    const pending = this.pending.get(requestId);
    if (!pending || pending.sessionId !== sessionId || pending.settling) return false;
    pending.settling = true;
    if (decision === 'accept' && pending.evaluatePolicy) {
      const policy = await this.evaluate(pending.evaluatePolicy, pending.request.args['method'] as string,
        pending.request.args['params'] as Record<string, unknown>);
      if (policy.status === 'rejected') decision = 'decline';
    }
    if (pending.abortSignal?.aborted) decision = 'cancel';

    if (pending.persistence && pending.revision !== undefined) {
      try {
        const persisted = await pending.persistence.resolve(
          requestId,
          pending.revision,
          decision === 'accept' ? 'approved' : 'cancelled',
          message ? { message } : undefined,
        );
        if (!persisted) { pending.settling = false; return false; }
      } catch (error) {
        this.logger.error('Native approval could not be persisted; execution remains blocked.', error);
        pending.settling = false;
        return false;
      }
    }
    // Durable approval records the human decision, not proof that native execution happened.
    if (pending.abortSignal?.aborted) decision = 'cancel';

    this.pending.delete(requestId);
    pending.abortSignal?.removeEventListener('abort', pending.abortHandler);
    pending.emit('tool:confirmation_invalidated', {
      requestId,
      toolCallId: pending.request.toolCallId,
      sessionId,
      reason: decision === 'accept' ? 'confirmed' : 'cancelled',
      ...(message ? { message } : {}),
    });
    pending.resolve(decision);
    return true;
  }

  getPending(sessionId: string): ToolConfirmationRequest[] {
    return [...this.pending.values()]
      .filter((pending) => pending.sessionId === sessionId)
      .map((pending) => pending.request);
  }

  private async evaluate(evaluate: NonNullable<NativeApprovalRequestInput['evaluatePolicy']>, method: string, params: Record<string, unknown>) {
    try { return await evaluate({ method, params }); }
    catch (error) {
      this.logger.error('Native approval policy failed; refusing native execution.', error);
      return { status: 'rejected' as const };
    }
  }

}
