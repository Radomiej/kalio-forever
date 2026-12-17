import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { createWorkflowError, type WorkflowError } from '../../common/utils/workflow-error.util';
import type { Logger } from '@nestjs/common';
import type { RuntimeAuditLogger } from './runtime-audit-logger.service';
import type { TurnState } from './turn-state';
import type { LLMAgentLoopRequest } from './llm-turn-runtime.types';

/** Consecutive truncated responses without a complete tool call that are retried before the turn fails. */
export const MAX_OUTPUT_TRUNCATION_RETRIES = 2;

/** Non-persisted corrective message appended to the request after a truncated response. */
export const OUTPUT_TRUNCATION_NUDGE: ContextManagedLLMMessage = {
  role: 'user',
  content: [
    'Your previous response was cut off because it reached the output token limit, so any unfinished tool call was discarded.',
    'Continue the task. Write large files in smaller pieces (several shorter writes or shorter scripts) and keep each response well under the limit.',
  ].join(' '),
};

export function outputLimitError(providerReason: string, attempts: number): WorkflowError {
  return createWorkflowError(
    'UNKNOWN',
    `LLM response hit the output token limit (${providerReason}) ${attempts} times in a row without a complete tool call or answer`,
    { source: 'llm-output-limit', retryable: false },
  );
}

/** Audits and logs one truncated response; throws the output-limit failure once retries are exhausted. */
export async function recordOutputTruncation(input: {
  runtimeAudit?: Pick<RuntimeAuditLogger, 'log'>;
  logger: Pick<Logger, 'warn'>;
  request: Pick<LLMAgentLoopRequest, 'runtimeKind' | 'sessionId' | 'turnId'>;
  iteration: number;
  providerReason: string;
  retryCount: number;
  state: Pick<TurnState, 'text' | 'toolCalls'>;
}): Promise<void> {
  const exhausted = input.retryCount > MAX_OUTPUT_TRUNCATION_RETRIES;
  await input.runtimeAudit?.log({
    eventName: exhausted ? 'llm.turn.output_truncated_exhausted' : 'llm.turn.output_truncated',
    sessionId: input.request.sessionId,
    turnId: input.request.turnId,
    status: exhausted ? 'failed' : 'running',
    reasonCode: 'output_token_limit',
    ...(exhausted ? { errorCode: 'UNKNOWN' } : {}),
    data: {
      runtimeKind: input.request.runtimeKind,
      iteration: input.iteration,
      providerReason: input.providerReason,
      retryCount: input.retryCount,
      retryLimit: MAX_OUTPUT_TRUNCATION_RETRIES,
      toolCallCount: input.state.toolCalls.length,
      textLength: input.state.text.length,
    },
  });
  input.logger.warn(
    `LLM output truncated (${input.providerReason}) session=${input.request.sessionId} iteration=${input.iteration} `
    + `tools=${input.state.toolCalls.length} retry=${input.retryCount}/${MAX_OUTPUT_TRUNCATION_RETRIES}`,
  );
  if (exhausted) throw outputLimitError(input.providerReason, input.retryCount);
}
