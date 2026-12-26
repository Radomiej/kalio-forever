import type { ChatMessage } from '@kalio/types';
import type { ToolActivity } from '../../store/agentStore';
import { historyToolCallStatus } from './ToolCallBubble.Status';

/**
 * Live tool activities are cleared when a turn starts and lost on F5. This rebuilds the same list, the
 * finished tool calls of the latest turn, from the stored messages. A call the live list knows wins.
 */
export function withLatestTurnToolHistory(
  liveActivities: ToolActivity[],
  messages: ChatMessage[],
): ToolActivity[] {
  const latestTurn = messages.slice(messages.map((message) => message.role).lastIndexOf('user') + 1);
  const resultByCallId = new Map(latestTurn
    .filter((message) => message.role === 'tool_result' && message.toolCallId)
    .map((message) => [message.toolCallId, message]));
  const liveCallIds = new Set(liveActivities.map((activity) => activity.callId));

  const restored = latestTurn.flatMap((message) => (message.toolCalls ?? []).flatMap((call): ToolActivity[] => {
    const resultMessage = resultByCallId.get(call.id);
    // Workflow steps are listed under the run itself, not as tools of the host chat.
    if (!resultMessage || liveCallIds.has(call.id) || call.args['architectureRunId']) return [];
    const data = parseContent(resultMessage.content);
    const { status, errorMessage } = historyToolCallStatus(data);
    const resultStatus = status === 'success' || status === 'cancelled' ? status : 'error';
    return [{
      callId: call.id,
      toolName: call.name,
      args: call.args,
      sessionId: message.sessionId,
      status: resultStatus,
      startedAt: message.createdAt,
      result: {
        callId: call.id,
        status: resultStatus,
        data,
        errorMessage: errorMessage ?? (status === 'unavailable' ? 'The result was not saved.' : undefined),
      },
    }];
  }));

  return restored.length === 0
    ? liveActivities
    : [...restored, ...liveActivities].sort((left, right) => left.startedAt - right.startedAt);
}

function parseContent(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    // Plain-text tool results are valid content; they are shown as they are.
    return content;
  }
}
