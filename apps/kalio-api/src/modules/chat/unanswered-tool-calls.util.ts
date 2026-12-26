import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';

export const UNANSWERED_TOOL_RESULT = JSON.stringify({
  status: 'interrupted',
  errorMessage: 'No result was recorded for this call. It was interrupted, or it is still running. Check the current state before you run it again.',
});

/**
 * Providers refuse a history in which a tool call has no result, and such a history never heals: every later
 * message in that chat would fail. A restart leaves these gaps (tool running, sibling calls of an approved one),
 * so each open call gets a result here, next to its call. Only the model's view changes; nothing is stored.
 */
export function answerOpenToolCalls(messages: ContextManagedLLMMessage[]): ContextManagedLLMMessage[] {
  const answered = new Set(messages.flatMap((message) => message.role === 'tool' && message.toolCallId ? [message.toolCallId] : []));
  const open = (message: ContextManagedLLMMessage) => message.role === 'assistant'
    ? (message.toolCalls ?? []).filter((call) => !answered.has(call.id)) : [];
  if (!messages.some((message) => open(message).length > 0)) return messages;

  const out: ContextManagedLLMMessage[] = [];
  let pending: ContextManagedLLMMessage[] = [];
  for (const message of messages) {
    // The results of one assistant message stay together, the recorded ones first.
    if (message.role !== 'tool') {
      out.push(...pending);
      pending = open(message).map((call) => ({ role: 'tool', content: UNANSWERED_TOOL_RESULT, toolCallId: call.id }));
    }
    out.push(message);
  }
  return [...out, ...pending];
}
