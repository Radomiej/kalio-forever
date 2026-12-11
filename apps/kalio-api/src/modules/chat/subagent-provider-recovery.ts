import type { ExecutionProfile } from '@kalio/types';
import { createWorkflowError, workflowFailureFromError } from '../../common/utils/workflow-error.util';
import type { DevinAcpHostRegistry } from '../agent-runtime/devin-cli-acp.registry';
import { DevinAcpIdleTimeoutError } from '../agent-runtime/devin-cli-acp.execution-guard';
import type { SessionsService } from './sessions.service';

export function isSubagentApprovalRejection(event: string, data: unknown): boolean {
  return event === 'tool:result' && typeof data === 'object' && data !== null
    && (('status' in data && data.status === 'cancelled')
      || ('errorCode' in data && data.errorCode === 'APPROVAL_VALIDATION_FAILED'));
}

/** A timeout invalidates the provider session before the graph is allowed to retry. */
export async function recoverTimedOutSubagent(input: {
  error: Error;
  executionProfile?: ExecutionProfile;
  sessionId: string;
  parentSignal?: AbortSignal;
  controller: AbortController;
  approvalRejected: boolean;
  registry?: Pick<DevinAcpHostRegistry, 'retireSession'>;
  sessions: Pick<SessionsService, 'bindExternalThread'>;
  loopExecution?: Promise<unknown>;
}): Promise<Error> {
  const failure = workflowFailureFromError(input.error);
  if (input.executionProfile?.kind !== 'devin-cli-acp' || !input.registry
    || !(failure.code === 'SUBAGENT_TIMEOUT' || input.error instanceof DevinAcpIdleTimeoutError)) return input.error;
  input.controller.abort(input.error);
  try {
    if (!await input.registry.retireSession(input.sessionId)) return input.error;
    if (input.loopExecution) await drainProviderLoop(input.loopExecution);
    // An empty binding forces session/new rather than restoring the poisoned ACP thread.
    await input.sessions.bindExternalThread(input.sessionId, '');
  } catch (cause) {
    throw createWorkflowError('CONTRACT_VIOLATION', 'Failed to tear down timed-out Devin host; recovery blocked.', {
      source: 'subagent-runtime', retryable: false, cause,
    });
  }
  const explicitNonretryable = 'retryable' in input.error && input.error.retryable === false;
  if (input.parentSignal?.aborted || explicitNonretryable) return input.error;
  if (input.approvalRejected) return createWorkflowError(failure.code, failure.message, {
    source: 'subagent-runtime', retryable: false, cause: input.error,
  });
  return createWorkflowError(failure.code, failure.message, {
    source: 'devin-cli-acp-poisoned-session', retryable: true, cause: input.error,
  });
}

async function drainProviderLoop(loop: Promise<unknown>): Promise<void> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.allSettled([loop]), new Promise<never>((_resolve, reject) => {
      deadline = setTimeout(() => reject(new Error('Timed-out Devin loop did not drain within 10 seconds.')), 10_000);
    })]);
  } finally { clearTimeout(deadline); }
}
