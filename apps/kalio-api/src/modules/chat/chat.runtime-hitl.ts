import type { SocketEvents, ToolConfirmationRequest } from '@kalio/types';
import type { HitlRequestService } from '../hitl/hitl-request.service';
import type { ChatService } from './chat.service';
import type { EmitFn } from './interfaces/stream-context.interface';
import type { ToolDispatchService } from './tool-dispatch.service';
import { STALE_APPROVAL_MESSAGE } from './stale-approval-reconciler';

export function mergePendingToolConfirmations(
  ...sources: readonly ToolConfirmationRequest[][]
): ToolConfirmationRequest[] {
  const byRequestId = new Map<string, ToolConfirmationRequest>();
  sources.flat().forEach((request) => {
    if (!byRequestId.has(request.requestId)) {
      byRequestId.set(request.requestId, request);
    }
  });
  return [...byRequestId.values()];
}

export async function replayPendingToolConfirmations(input: {
  sessionId: string;
  replayedRequestIds: Set<string>;
  toolDispatch: Pick<ToolDispatchService, 'getPendingConfirmations'>;
  hitlRequests?: Pick<HitlRequestService, 'listPendingToolConfirmations'>;
  replay: (request: ToolConfirmationRequest) => void;
}): Promise<void> {
  const durableRequests = input.hitlRequests
    ? await input.hitlRequests.listPendingToolConfirmations(input.sessionId)
    : [];
  for (const request of mergePendingToolConfirmations(
    input.toolDispatch.getPendingConfirmations(input.sessionId),
    durableRequests,
  )) {
    if (input.replayedRequestIds.has(request.requestId)) continue;
    input.replayedRequestIds.add(request.requestId);
    input.replay(request);
  }
}

export async function resolveToolConfirmation(input: {
  payload: SocketEvents['tool:confirm'];
  toolDispatch: Pick<ToolDispatchService, 'resolveConfirmation'> & Partial<Pick<ToolDispatchService, 'resolveConfirmationFromGateway'>>;
  chatService?: Pick<ChatService, 'approveAndResumeTool'> & Partial<Pick<ChatService, 'hasPendingToolConfirmation' | 'getStaleApprovalCode'>>;
  emit: EmitFn;
  /** Supplied only by the gateway after session membership validation, never from payload. */
  gatewaySocketId?: string;
}): Promise<void> {
  const { payload } = input;
  const status = input.gatewaySocketId && input.toolDispatch.resolveConfirmationFromGateway
    ? await input.toolDispatch.resolveConfirmationFromGateway(payload.requestId, payload.sessionId, input.gatewaySocketId, payload.message)
    : payload.message
    ? await input.toolDispatch.resolveConfirmation(payload.requestId, payload.sessionId, payload.message)
    : await input.toolDispatch.resolveConfirmation(payload.requestId, payload.sessionId);
  if (status !== 'not_found') return;

  const resumed = await input.chatService?.approveAndResumeTool(
    payload.requestId,
    payload.sessionId,
    payload.message,
    input.emit,
  );
  if (resumed) return;
  // T-27 §6: a stale row was closed instead of resumed (or a concurrent sweep won the race).
  if (await input.chatService?.getStaleApprovalCode?.(payload.requestId, payload.sessionId)) {
    input.emit('tool:confirmation_invalidated', {
      requestId: payload.requestId, sessionId: payload.sessionId, reason: 'replay_stale', message: STALE_APPROVAL_MESSAGE,
    });
    return;
  }
  // Still pending: the session slot is busy with another turn; the approval stays valid.
  if (await input.chatService?.hasPendingToolConfirmation?.(payload.requestId, payload.sessionId)) return;
  input.emit('tool:confirmation_invalidated', {
    requestId: payload.requestId,
    sessionId: payload.sessionId,
    reason: 'not_found',
    message: 'This approval is no longer active.',
  });
}

export async function cancelToolConfirmation(input: {
  payload: SocketEvents['tool:cancel'];
  toolDispatch: Pick<ToolDispatchService, 'cancelConfirmation'>;
  chatService?: Pick<ChatService, 'cancelPendingTool'>;
  emit: EmitFn;
}): Promise<void> {
  const { payload } = input;
  const status = payload.message
    ? await input.toolDispatch.cancelConfirmation(payload.requestId, payload.sessionId, payload.message)
    : await input.toolDispatch.cancelConfirmation(payload.requestId, payload.sessionId);
  if (status !== 'not_found') return;

  const cancelled = await input.chatService?.cancelPendingTool(
    payload.requestId,
    payload.sessionId,
    payload.message,
  );
  input.emit('tool:confirmation_invalidated', cancelled
    ? {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        reason: 'cancelled',
        ...(payload.message ? { message: payload.message } : {}),
      }
    : {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        reason: 'not_found',
        message: 'This approval is no longer active.',
      });
}
