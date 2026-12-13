import type { ChatMessage, ConversationTitleSettings } from '@kalio/types';

const DEFAULT_SESSION_TITLE = 'New Chat';

export function buildOptimisticSessionTitle(content: string): string {
  const preview = content.slice(0, 50).trim();
  return preview + (content.length > 50 ? '...' : '');
}

export function shouldRequestGeneratedTitle(
  sessionTitle: string,
  sessionMessages: ChatMessage[],
  settings: ConversationTitleSettings,
): boolean {
  const userMessages = sessionMessages.filter((message) => message.role === 'user');
  const assistantMessages = sessionMessages.filter((message) => message.role === 'assistant');

  if (
    settings.autoRenameEnabled
    && assistantMessages.length >= settings.renameEveryReplies
    && assistantMessages.length % settings.renameEveryReplies === 0
  ) {
    return true;
  }

  if (userMessages.length !== 1 || assistantMessages.length < 1) {
    return false;
  }

  if (sessionTitle === DEFAULT_SESSION_TITLE || sessionTitle === '') {
    return true;
  }

  if (sessionTitle === buildOptimisticSessionTitle(userMessages[0].content)) {
    return true;
  }

  return false;
}
