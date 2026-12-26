import { Injectable, Logger, Optional } from '@nestjs/common';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import type { EmitFn } from './interfaces/stream-context.interface';

/**
 * Phone and Telegram decisions for an approval that no worker waits for any more (after a restart).
 * Same path as the web app's Approve and Deny; events go to the web clients that watch the chat.
 */
@Injectable()
export class ApprovalAfterRestartService {
  private readonly logger = new Logger(ApprovalAfterRestartService.name);

  constructor(
    private readonly chat: ChatService,
    private readonly hitl: HitlRequestService,
    @Optional() private readonly gateway?: ChatGateway,
  ) {}

  /** Resolves once the decision is stored (true) or refused (false), not when the resumed turn ends. */
  async decide(requestId: string, decision: 'approve' | 'cancel', message?: string): Promise<boolean> {
    const row = await this.hitl.getById(requestId);
    // Native and host-only approvals have their own rules and stay out of this path.
    if (!row || row.status !== 'pending' || row.kind !== 'tool_confirmation'
      || row.continuation?.['kind'] !== 'approved_tool_then_resume_turn'
      || Object.hasOwn(row.continuation, 'hostConfirmationRequirement')) return false;
    const { sessionId } = row;
    const emit: EmitFn = (event, data) => this.gateway?.emitSessionEvent(sessionId, event, data);
    const closeCard = (reason: 'confirmed' | 'cancelled') =>
      emit('tool:confirmation_invalidated', { requestId, sessionId, reason, ...(message ? { message } : {}) });

    if (decision === 'cancel') {
      const cancelled = await this.chat.cancelPendingTool(requestId, sessionId, message);
      if (cancelled) closeCard('cancelled');
      return cancelled;
    }
    return new Promise<boolean>((resolve) => {
      const onApproved = () => { closeCard('confirmed'); resolve(true); };
      this.chat.approveAndResumeTool(requestId, sessionId, message, emit, onApproved).then(resolve, (error: unknown) => {
        this.logger.error(`Resume after approval ${requestId} failed: ${error instanceof Error ? error.message : String(error)}`);
        resolve(false);
      });
    });
  }
}
