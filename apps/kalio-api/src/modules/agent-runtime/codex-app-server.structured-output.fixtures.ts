import type { LLMStructuredOutputRequest } from '@kalio/types';
import type { CodexServerNotification } from './codex-app-server.host';

// Offline protocol: codex-cli 0.167.0, app-server generate-json-schema --experimental.
// TurnStartParams.outputSchema constrains the final assistant message. Both
// ItemCompletedNotification.item and TurnCompletedNotification.turn.items use
// ThreadItem { type: 'agentMessage', id, text, phase?: 'final_answer' | 'partial_answer' | 'commentary' | null }.
const request: LLMStructuredOutputRequest = {
  name: 'fixture', strict: true,
  schema: {
    type: 'object', additionalProperties: false,
    properties: { answer: { type: 'string' }, reason: { type: ['string', 'null'] } },
    required: ['answer', 'reason'],
  },
};
const value = { answer: 'Accepted', reason: null };
export const finalMessageItem = { type: 'agentMessage', id: 'item-final', phase: 'final_answer', text: JSON.stringify(value) };
export const completedTurn = (items: unknown[] = []): CodexServerNotification => ({
  method: 'turn/completed',
  params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null, items } },
});
export const completedItem = (item: unknown): CodexServerNotification => ({
  method: 'item/completed', params: { completedAtMs: 1, threadId: 'thread-1', turnId: 'turn-1', item },
});
export const codexStructuredOutputCases = [
  { name: 'item/completed final message', request, value, notifications: [completedItem(finalMessageItem), completedTurn()] },
  { name: 'turn/completed items snapshot', request, value, notifications: [completedTurn([finalMessageItem])] },
  { name: 'deduplicated final message', request, value, notifications: [completedItem(finalMessageItem), completedTurn([finalMessageItem])] },
  { name: 'commentary before final answer', request, value, notifications: [
    completedItem({ ...finalMessageItem, id: 'commentary', phase: 'commentary', text: '{"wrong":true}' }),
    completedItem({ ...finalMessageItem, id: 'partial', phase: 'partial_answer', text: '{"partial":true}' }),
    completedItem(finalMessageItem), completedTurn(),
  ] },
];
