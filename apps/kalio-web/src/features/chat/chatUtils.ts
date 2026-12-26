import type { ChatMessage } from '@kalio/types';
import type { AgentTurn } from '../../store/sessionStore';
import { mergeThinkingSnapshots } from '../../store/sessionStore.chunks';

export type ChatTimelineEntry =
  | { kind: 'user_message'; message: ChatMessage }
  | { kind: 'agent_turn'; turn: AgentTurn };

type DurableTurnMessage = ChatMessage & {
  promptMessageId?: string;
};

function getDurablePromptMessageId(message: ChatMessage): string | undefined {
  const promptMessageId = (message as DurableTurnMessage).promptMessageId;
  return typeof promptMessageId === 'string' && promptMessageId.trim().length > 0 ? promptMessageId : undefined;
}

function isWorkflowEnvelopeMessage(message: ChatMessage): boolean {
  return message.architectureRun?.hostProjectionKind === 'workflow-envelope';
}

/**
 * Returns a Set of toolCallIds for which a user message appears AFTER
 * the corresponding tool_result — i.e., the user already submitted an answer.
 */
export function computeAnsweredCallIds(messages: ChatMessage[]): Set<string> {
  const answered = new Set<string>();
  let hasUserAfter = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === 'user') {
      hasUserAfter = true;
    } else if (msg.role === 'tool_result' && msg.toolCallId && hasUserAfter) {
      answered.add(msg.toolCallId);
    }
  }
  return answered;
}

function buildMessageSyncKey(message: ChatMessage): string | null {
  if (message.role === 'tool_result') {
    return message.toolCallId ? `tool_result:${message.sessionId}:${message.toolCallId}` : null;
  }

  if (message.role === 'user') {
    const attachmentsKey = (message.attachments ?? [])
      .map((attachment) => `${attachment.path}:${attachment.mimeType}`)
      .join('|');
    return `user:${message.sessionId}:${attachmentsKey}:${message.content}`;
  }

  return null;
}

function mergeMessageCopies(currentMessage: ChatMessage, loadedMessage: ChatMessage): ChatMessage {
  return {
    ...loadedMessage,
    ...currentMessage,
    // A tab that joined halfway has only the end of an answer, and a running answer is saved later than it is shown.
    content: loadedMessage.role === 'assistant' && loadedMessage.content.length > currentMessage.content.length
      ? loadedMessage.content : currentMessage.content || loadedMessage.content,
    turnId: currentMessage.turnId ?? loadedMessage.turnId,
    promptMessageId: currentMessage.promptMessageId ?? loadedMessage.promptMessageId,
    thinking: mergeThinkingSnapshots(currentMessage.thinking, loadedMessage.thinking),
    // Calls are append-only across approval resumes; a local prefix must not hide durable calls.
    toolCalls: currentMessage.toolCalls && loadedMessage.toolCalls
      ? [...new Map([...currentMessage.toolCalls, ...loadedMessage.toolCalls]
        .map((call) => [call.id, call])).values()]
      : currentMessage.toolCalls ?? loadedMessage.toolCalls,
    toolCallId: currentMessage.toolCallId ?? loadedMessage.toolCallId,
    attachments: currentMessage.attachments ?? loadedMessage.attachments,
    streaming: currentMessage.streaming ?? loadedMessage.streaming,
    createdAt: Math.min(currentMessage.createdAt, loadedMessage.createdAt),
  };
}

function shiftUnmatchedMessage(
  messages: ChatMessage[] | undefined,
  matchedLoadedIds: Set<string>,
): ChatMessage | undefined {
  while (messages && messages.length > 0) {
    const candidate = messages.shift();
    if (candidate && !matchedLoadedIds.has(candidate.id)) {
      return candidate;
    }
  }

  return undefined;
}

export function mergeFetchedMessages(currentMessages: ChatMessage[], loadedMessages: ChatMessage[]): ChatMessage[] {
  const merged = new Map<string, ChatMessage>();
  const matchedLoadedIds = new Set<string>();
  const loadedBySyncKey = new Map<string, ChatMessage[]>();
  const promptMessageIdAliases = new Map<string, string>();

  [...loadedMessages]
    .sort((left, right) => left.createdAt - right.createdAt)
    .forEach((message) => {
    merged.set(message.id, message);

      const syncKey = buildMessageSyncKey(message);
      if (!syncKey) {
        return;
      }

      const bucket = loadedBySyncKey.get(syncKey) ?? [];
      bucket.push(message);
      loadedBySyncKey.set(syncKey, bucket);
    });

  [...currentMessages]
    .sort((left, right) => left.createdAt - right.createdAt)
    .forEach((message) => {
    const existing = merged.get(message.id);
    if (!existing) {
      const syncKey = buildMessageSyncKey(message);
      const matchedLoaded = syncKey
        ? shiftUnmatchedMessage(loadedBySyncKey.get(syncKey), matchedLoadedIds)
        : undefined;

      if (matchedLoaded) {
        matchedLoadedIds.add(matchedLoaded.id);
        if (matchedLoaded.role === 'user' && matchedLoaded.id !== message.id) {
          promptMessageIdAliases.set(matchedLoaded.id, message.id);
        }
        merged.delete(matchedLoaded.id);
        merged.set(message.id, mergeMessageCopies(message, matchedLoaded));
        return;
      }

      merged.set(message.id, message);
      return;
    }

      matchedLoadedIds.add(existing.id);
      merged.set(message.id, mergeMessageCopies(message, existing));
    });

  return [...merged.values()]
    .map((message) => {
      if (!message.promptMessageId) {
        return message;
      }

      const aliasedPromptMessageId = promptMessageIdAliases.get(message.promptMessageId);
      return aliasedPromptMessageId ? { ...message, promptMessageId: aliasedPromptMessageId } : message;
    })
    .sort((left, right) => left.createdAt - right.createdAt);
}

/**
 * Reconstructs a list of AgentTurns from persisted messages.
 *
 * A single agent cycle spans ALL assistant messages between two user messages
 * (multiple LLM iterations are grouped under one turn). This mirrors the live
 * streaming behaviour where `startAgentTurn` opens one turn and
 * `addTurnItem` appends items from every iteration until `finalizeAgentTurn`.
 *
 * Previous behaviour (one turn per assistant message) caused scrambled rendering:
 * the index-based timeline paired userMsgs[i] with agentTurns[i], so 3 agent
 * turns for 1 user message would pull unrelated user messages out of position.
 */
export function buildTurnsFromHistory(messages: ChatMessage[], sessionId: string): AgentTurn[] {
  const assistantMessages = messages.filter((message) => message.role === 'assistant');
  const canUseDurableLinkage = assistantMessages.length > 0
    && assistantMessages.every((message) => Boolean(message.turnId && message.promptMessageId));

  if (canUseDurableLinkage) {
    const turnsById = new Map<string, AgentTurn>();
    const orderedTurns: AgentTurn[] = [];

    for (const msg of messages) {
      if (msg.role !== 'assistant' || !msg.turnId || !msg.promptMessageId) continue;

      let turn = turnsById.get(msg.turnId);
      if (!turn) {
        turn = {
          id: msg.turnId,
          sessionId,
          promptMessageId: msg.promptMessageId,
          ...(isWorkflowEnvelopeMessage(msg) ? { turnKind: 'workflow-envelope' as const } : {}),
          items: [],
          done: true,
        };
        turnsById.set(msg.turnId, turn);
        orderedTurns.push(turn);
      } else if (isWorkflowEnvelopeMessage(msg)) {
        turn.turnKind = 'workflow-envelope';
      }

      if (msg.thinking) turn.items.push({ kind: 'thinking', messageId: msg.id });
      turn.items.push({ kind: 'text', messageId: msg.id });
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          turn.items.push({ kind: 'tool', callId: tc.id });
        }
      }
    }

    return orderedTurns.filter((turn) => turn.items.length > 0);
  }

  // TODO: legacy fallback - old persisted messages predate turn linkage, so replay still uses chronological reconstruction here.
  const turns: AgentTurn[] = [];
  let turnIndex = 0;
  let currentItems: AgentTurn['items'] = [];
  let firstMsgId: string | null = null;
  let currentPromptMessageId: string | undefined;
  let currentTurnKind: AgentTurn['turnKind'];

  const flushTurn = () => {
    if (currentItems.length === 0 || firstMsgId === null) return;
    turns.push({
      id: `history-turn-${turnIndex++}-${firstMsgId}`,
      sessionId,
      promptMessageId: currentPromptMessageId,
      ...(currentTurnKind ? { turnKind: currentTurnKind } : {}),
      items: currentItems,
      done: true,
    });
    currentItems = [];
    firstMsgId = null;
    currentTurnKind = undefined;
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      // A user message closes the current agent cycle and starts a new one.
      flushTurn();
      currentPromptMessageId = msg.id;
      continue;
    }
    if (msg.role !== 'assistant') continue;

    const durablePromptMessageId = getDurablePromptMessageId(msg);
    if (durablePromptMessageId && durablePromptMessageId !== currentPromptMessageId) {
      flushTurn();
      currentPromptMessageId = durablePromptMessageId;
    }

    if (firstMsgId === null) firstMsgId = msg.id;
    if (isWorkflowEnvelopeMessage(msg)) {
      currentTurnKind = 'workflow-envelope';
    }
    if (msg.thinking) currentItems.push({ kind: 'thinking', messageId: msg.id });
    currentItems.push({ kind: 'text', messageId: msg.id });
    if (msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        currentItems.push({ kind: 'tool', callId: tc.id });
      }
    }
  }
  flushTurn(); // flush trailing cycle (last assistant messages with no subsequent user message)

  return turns;
}

export function buildCallIdToNameFromMessages(
  messages: ChatMessage[],
  existing: Record<string, string> = {},
): Record<string, string> {
  const mapping = { ...existing };
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.toolCalls) continue;
    for (const toolCall of message.toolCalls) {
      mapping[toolCall.id] = toolCall.name;
    }
  }
  return mapping;
}

function architectureRunIdByToolCall(messages: ChatMessage[]): Map<string, string> {
  const runIdByCallId = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.toolCalls) {
      continue;
    }
    for (const toolCall of message.toolCalls) {
      const runId = toolCall.args['architectureRunId'];
      if (typeof runId === 'string' && runId.length > 0) {
        runIdByCallId.set(toolCall.id, runId);
      }
    }
  }
  return runIdByCallId;
}

function architectureRunIdForTurn(
  turn: AgentTurn,
  messageById: Map<string, ChatMessage>,
  runIdByCallId: Map<string, string>,
): string | null {
  for (const item of turn.items) {
    if (item.kind === 'text' || item.kind === 'thinking') {
      const runId = messageById.get(item.messageId)?.architectureRun?.runId;
      if (runId) {
        return runId;
      }
      continue;
    }

    const runId = runIdByCallId.get(item.callId);
    if (runId) {
      return runId;
    }
  }
  return null;
}

function suppressRawArchitectureTurnsCoveredByWorkflowEnvelope(
  messages: ChatMessage[],
  turns: AgentTurn[],
): AgentTurn[] {
  const messageById = new Map(messages.map((message) => [message.id, message] as const));
  const runIdByCallId = architectureRunIdByToolCall(messages);
  const workflowEnvelopeRunIds = new Set(
    turns
      .filter((turn) => turn.turnKind === 'workflow-envelope')
      .map((turn) => architectureRunIdForTurn(turn, messageById, runIdByCallId))
      .filter((runId): runId is string => Boolean(runId)),
  );

  if (workflowEnvelopeRunIds.size === 0) {
    return turns;
  }

  return turns.filter((turn) => {
    if (turn.turnKind === 'workflow-envelope') {
      return true;
    }
    const runId = architectureRunIdForTurn(turn, messageById, runIdByCallId);
    return !runId || !workflowEnvelopeRunIds.has(runId);
  });
}

function promptMessageIdFromTurnMessages(
  turn: AgentTurn,
  messageById: Map<string, ChatMessage>,
  knownUserIds: Set<string>,
): string | null {
  for (const item of turn.items) {
    if (item.kind !== 'text' && item.kind !== 'thinking') {
      continue;
    }

    const message = messageById.get(item.messageId);
    if (!message) {
      continue;
    }

    const promptMessageId = getDurablePromptMessageId(message);
    if (promptMessageId && knownUserIds.has(promptMessageId)) {
      return promptMessageId;
    }
  }

  return null;
}

function turnWithRenderablePromptMessageId(
  turn: AgentTurn,
  messageById: Map<string, ChatMessage>,
  knownUserIds: Set<string>,
): AgentTurn {
  if (turn.promptMessageId && knownUserIds.has(turn.promptMessageId)) {
    return turn;
  }

  const promptMessageId = promptMessageIdFromTurnMessages(turn, messageById, knownUserIds);
  return promptMessageId ? { ...turn, promptMessageId } : turn;
}

export function buildConversationTimeline(messages: ChatMessage[], agentTurns: AgentTurn[]): ChatTimelineEntry[] {
  const userMessages = messages.filter((message) => message.role === 'user');
  const messageById = new Map(messages.map((message) => [message.id, message] as const));
  const renderableAgentTurns = suppressRawArchitectureTurnsCoveredByWorkflowEnvelope(messages, agentTurns);
  const turnsByPromptMessageId = new Map<string, AgentTurn[]>();
  const leadingTurns: AgentTurn[] = [];
  const trailingTurns: AgentTurn[] = [];
  const knownUserIds = new Set(userMessages.map((message) => message.id));

  renderableAgentTurns.forEach((turn) => {
    const renderableTurn = turnWithRenderablePromptMessageId(turn, messageById, knownUserIds);
    if (!renderableTurn.promptMessageId) {
      leadingTurns.push(renderableTurn);
      return;
    }

    if (!knownUserIds.has(renderableTurn.promptMessageId)) {
      trailingTurns.push(renderableTurn);
      return;
    }

    const bucket = turnsByPromptMessageId.get(renderableTurn.promptMessageId) ?? [];
    bucket.push(renderableTurn);
    turnsByPromptMessageId.set(renderableTurn.promptMessageId, bucket);
  });

  const timeline: ChatTimelineEntry[] = leadingTurns.map((turn) => ({ kind: 'agent_turn', turn }));

  userMessages.forEach((message) => {
    timeline.push({ kind: 'user_message', message });
    (turnsByPromptMessageId.get(message.id) ?? []).forEach((turn) => {
      timeline.push({ kind: 'agent_turn', turn });
    });
  });

  trailingTurns.forEach((turn) => {
    timeline.push({ kind: 'agent_turn', turn });
  });

  return timeline;
}
