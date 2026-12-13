import type { LLMMessage } from '@kalio/types';

export interface ContextManagedLLMMessage extends LLMMessage {
  reasoningContent?: string;
  contextPreviewSource?: 'draft';
  /** Appended at stream time by ToolImageInputService (tool output, not user speech); never persisted. */
  syntheticToolImages?: true;
}

export function getReasoningContent(message: ContextManagedLLMMessage): string {
  return typeof message.reasoningContent === 'string' ? message.reasoningContent : '';
}
