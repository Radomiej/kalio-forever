import type { ArchitectureChatRunSummary, ChatMessage, SubagentToolResult } from '@kalio/types';
import { parseSubagentToolResult } from './architectureSubagentToolResult';
import { architectureTraceActivitySummary } from './architectureTraceContent';

/**
 * A summary rebuilt only from projected run_subagent tool calls carries no durable run status. Its `status`
 * field is a type placeholder; consumers must not derive live (running/pending) or terminal state from it.
 */
export type InferredArchitectureRunSummary = ArchitectureChatRunSummary & { statusEvidence: 'inferred' };

export function hasDurableArchitectureRunStatus(run: ArchitectureChatRunSummary | null | undefined): boolean {
  return Boolean(run) && !(run && 'statusEvidence' in run && run.statusEvidence === 'inferred');
}

export function findArchitectureRunInMessages(messages: ChatMessage[]): ArchitectureChatRunSummary | null {
  const persisted = [...messages].reverse().find((message) => message.architectureRun)?.architectureRun;
  if (persisted) {
    return persisted;
  }

  const toolCalls = messages
    .filter((message) => message.role === 'assistant' && message.toolCalls)
    .flatMap((message) => message.toolCalls ?? [])
    .filter((toolCall) => toolCall.name === 'run_subagent' && typeof toolCall.args['architectureRunId'] === 'string');
  if (toolCalls.length === 0) {
    return null;
  }

  const runId = toolCalls[0].args['architectureRunId'] as string;
  const schemaLabel = typeof toolCalls[0].args['schemaName'] === 'string'
    ? toolCalls[0].args['schemaName']
    : typeof toolCalls[0].args['schemaId'] === 'string'
      ? toolCalls[0].args['schemaId']
      : 'architecture-run';
  const resultByCallId = new Map<string, SubagentToolResult>();
  messages
    .filter((message) => message.role === 'tool_result' && message.toolCallId)
    .forEach((message) => {
      const result = parseSubagentToolResult(message.content);
      if (result && message.toolCallId) {
        resultByCallId.set(message.toolCallId, result);
      }
    });

  const participantTrace = toolCalls.map((toolCall): ArchitectureChatRunSummary['trace'][number] => {
    const result = resultByCallId.get(toolCall.id);
    const nodeId = typeof toolCall.args['nodeId'] === 'string' ? toolCall.args['nodeId'] : undefined;
    return {
      speaker: 'participant',
      content: result?.result ?? '',
      actionSummary: architectureTraceActivitySummary('participant'),
      action: 'participant_completed',
      detail: nodeId ? `Ready for ${nodeId}.` : 'Output recorded.',
      eventId: typeof result?.taskId === 'string' ? result.taskId : toolCall.id,
      nodeId,
      nextNodeId: 'router',
      stream: result
        ? {
            streamGroupId: runId,
            branchSessionId: result.childSessionId,
            status: 'completed',
            chunkCount: 0,
            text: result.result,
          }
        : undefined,
    };
  });

  const inferred: InferredArchitectureRunSummary = {
    runId,
    schemaId: schemaLabel,
    // Type placeholder only: tool calls do not say whether the run is live or terminal (see statusEvidence).
    status: 'running',
    statusEvidence: 'inferred',
    hostProjectionKind: 'workflow-envelope',
    trace: participantTrace.sort(compareTraceByArchitectureEvent),
    routeHops: [],
  };
  return inferred;
}

function compareTraceByArchitectureEvent(
  left: ArchitectureChatRunSummary['trace'][number],
  right: ArchitectureChatRunSummary['trace'][number],
): number {
  const leftSequence = architectureEventSequence(left.eventId);
  const rightSequence = architectureEventSequence(right.eventId);
  if (leftSequence !== rightSequence) {
    return leftSequence - rightSequence;
  }
  return 0;
}

function architectureEventSequence(eventId: string | undefined): number {
  if (!eventId) {
    return Number.MAX_SAFE_INTEGER;
  }
  const match = /:event:(\d+)(?!.*:event:\d+)/.exec(eventId);
  return match ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

