import { NotFoundException, type Logger } from '@nestjs/common';
import type { SocketEvents } from '@kalio/types';
import type { SessionsService } from './sessions.service';
import { isWorkflowChildRuntimeContext, WORKFLOW_CHILD_READ_ONLY_MESSAGE } from '../../common/utils/workflow-child-session.util';

/** T-17 §12.2 gap 1/8: user sends never start a turn in a workflow child session (docs/spec/workflow-child-read-only.md). */
export async function isWorkflowChildSession(sessions: Pick<SessionsService, 'get'>, sessionId: string, logger: Logger): Promise<boolean> {
  try {
    return isWorkflowChildRuntimeContext((await sessions.get(sessionId)).runtimeContext);
  } catch (error) {
    if (error instanceof NotFoundException) return false; // Unknown ids keep today's path (the pipeline ensures the session).
    logger.error(`Workflow child check failed session=${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

/** Replies to the sender only; the payload reuses QUEUE_DROPPED because the chat:error code union is frozen in @kalio/types. */
export async function rejectWorkflowChildSend(
  sessions: Pick<SessionsService, 'get'>, sessionId: string, reply: (payload: SocketEvents['chat:error']) => void, logger: Logger,
): Promise<boolean> {
  if (!await isWorkflowChildSession(sessions, sessionId, logger)) return false;
  logger.warn(`Rejected a user send to workflow child session ${sessionId}`);
  reply({ sessionId, code: 'QUEUE_DROPPED', message: WORKFLOW_CHILD_READ_ONLY_MESSAGE, hadContent: false });
  return true;
}
