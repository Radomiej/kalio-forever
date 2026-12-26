import type {
  CLIAgentSessionSnapshot,
  CLIAgentSessionStatus,
  ChatMessage,
  WorkflowFailure,
} from '@kalio/types';
import { isWorkflowErrorCode } from '../../common/utils/workflow-error.util';

const CLI_AGENT_SESSION_STATUSES = new Set<CLIAgentSessionStatus>([
  'idle',
  'running',
  'completed',
  'failed',
  'stopped',
]);

function isCliAgentSessionStatus(value: unknown): value is CLIAgentSessionStatus {
  return typeof value === 'string' && CLI_AGENT_SESSION_STATUSES.has(value as CLIAgentSessionStatus);
}

function parseWorkflowFailure(value: unknown): WorkflowFailure | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    !isWorkflowErrorCode(record['code'])
    || typeof record['retryable'] !== 'boolean'
    || typeof record['message'] !== 'string'
  ) {
    return undefined;
  }

  return {
    code: record['code'],
    retryable: record['retryable'],
    message: record['message'],
    source: typeof record['source'] === 'string' ? record['source'] : undefined,
  };
}

export function parsePersistedSnapshot(content: string | null): CLIAgentSessionSnapshot | null {
  if (!content) {
    return null;
  }

  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (
      typeof parsed['childSessionId'] !== 'string' ||
      typeof parsed['parentSessionId'] !== 'string' ||
      typeof parsed['agentId'] !== 'string' ||
      typeof parsed['workdir'] !== 'string' ||
      !isCliAgentSessionStatus(parsed['status']) ||
      typeof parsed['lastPrompt'] !== 'string' ||
      typeof parsed['updatedAt'] !== 'number'
    ) {
      return null;
    }

    return {
      childSessionId: parsed['childSessionId'],
      parentSessionId: parsed['parentSessionId'],
      agentId: parsed['agentId'],
      workdir: parsed['workdir'],
      status: parsed['status'],
      lastPrompt: parsed['lastPrompt'],
      updatedAt: parsed['updatedAt'],
      startedAt: typeof parsed['startedAt'] === 'number' ? parsed['startedAt'] : undefined,
      completedAt: typeof parsed['completedAt'] === 'number' ? parsed['completedAt'] : undefined,
      activeCallId: typeof parsed['activeCallId'] === 'string' ? parsed['activeCallId'] : undefined,
      errorCode: isWorkflowErrorCode(parsed['errorCode']) ? parsed['errorCode'] : undefined,
      failure: parseWorkflowFailure(parsed['failure']),
      lastOutput: typeof parsed['lastOutput'] === 'string' ? parsed['lastOutput'] : typeof parsed['output'] === 'string' ? parsed['output'] : undefined,
      lastExitCode: typeof parsed['lastExitCode'] === 'number' ? parsed['lastExitCode'] : typeof parsed['exitCode'] === 'number' ? parsed['exitCode'] : undefined,
      recoveryAttempts: typeof parsed['recoveryAttempts'] === 'number' ? parsed['recoveryAttempts'] : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * The state of a turn that no worker runs any more (after a restart): a call without a result, or a saved
 * "running". Without this, the result of the previous turn is reported as the result of the lost one.
 */
export function lostTurnState(history: readonly ChatMessage[], persisted: CLIAgentSessionSnapshot | null):
Pick<CLIAgentSessionSnapshot, 'status' | 'errorCode' | 'failure' | 'lastOutput' | 'lastExitCode'> | null {
  const lastCall = [...history].reverse().find((message) => message.role === 'assistant' && message.toolCalls?.length)?.toolCalls?.at(-1);
  const answered = history.some((message) => message.role === 'tool_result' && message.toolCallId === lastCall?.id);
  if ((!lastCall || answered) && persisted?.status !== 'running') return null;
  const message = 'Kalio stopped while this agent was working, so its result is unknown. Check the working directory before you continue.';
  return {
    status: 'failed',
    errorCode: 'CLI_AGENT_ERROR',
    failure: { code: 'CLI_AGENT_ERROR', retryable: false, message, source: 'cli-agent-session-runtime' },
    lastOutput: message,
    lastExitCode: undefined,
  };
}
