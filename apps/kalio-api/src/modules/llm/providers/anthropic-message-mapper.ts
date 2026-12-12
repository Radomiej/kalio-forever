/**
 * Pure mapping between Kalio LLM messages/tools and the Anthropic Messages API request shape.
 */
import type { LLMContent } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';
import type { LLMToolDef } from '../llm.types';

export type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string } }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface AnthropicRequestMessages {
  system?: string;
  messages: AnthropicMessage[];
}

const DATA_URL_PATTERN = /^data:([^;,]+);base64,(.*)$/s;

/** Anthropic tool_use ids must match ^[a-zA-Z0-9_-]+$; ids from other providers may not. */
export function sanitizeToolUseId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return cleaned.length > 0 ? cleaned : 'toolu_unknown';
}

export function buildAnthropicMessages(messages: ContextManagedLLMMessage[]): AnthropicRequestMessages {
  const systemParts: string[] = [];
  const mapped: AnthropicMessage[] = [];

  for (const message of messages) {
    if (message.role === 'system') {
      const text = contentToText(message.content);
      if (text) systemParts.push(text);
      continue;
    }
    if (message.role === 'tool') {
      pushMessage(mapped, 'user', [{
        type: 'tool_result',
        tool_use_id: sanitizeToolUseId(message.toolCallId ?? ''),
        content: contentToText(message.content),
      }]);
      continue;
    }
    if (message.role === 'assistant') {
      const blocks: AnthropicContentBlock[] = contentToBlocks(message.content);
      for (const call of message.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: sanitizeToolUseId(call.id), name: call.name, input: call.args });
      }
      pushMessage(mapped, 'assistant', blocks);
      continue;
    }
    pushMessage(mapped, 'user', contentToBlocks(message.content));
  }

  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    messages: mapped,
  };
}

export function buildAnthropicTools(tools: LLMToolDef[]): AnthropicTool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: { type: 'object', ...tool.parameters },
  }));
}

/** Merges consecutive same-role messages; tool_result blocks must lead a user turn. */
function pushMessage(target: AnthropicMessage[], role: AnthropicMessage['role'], blocks: AnthropicContentBlock[]): void {
  if (blocks.length === 0) {
    return;
  }
  const last = target[target.length - 1];
  if (last && last.role === role) {
    last.content.push(...blocks);
    if (role === 'user') {
      last.content.sort((a, b) => Number(b.type === 'tool_result') - Number(a.type === 'tool_result'));
    }
    return;
  }
  target.push({ role, content: [...blocks] });
}

function contentToBlocks(content: LLMContent): AnthropicContentBlock[] {
  if (typeof content === 'string') {
    return content.length > 0 ? [{ type: 'text', text: content }] : [];
  }
  const blocks: AnthropicContentBlock[] = [];
  for (const part of content) {
    if (part.type === 'text') {
      if (part.text.length > 0) blocks.push({ type: 'text', text: part.text });
      continue;
    }
    const match = DATA_URL_PATTERN.exec(part.image_url.url);
    blocks.push({
      type: 'image',
      source: match
        ? { type: 'base64', media_type: match[1]!, data: match[2]! }
        : { type: 'url', url: part.image_url.url },
    });
  }
  return blocks;
}

function contentToText(content: LLMContent): string {
  if (typeof content === 'string') {
    return content;
  }
  return content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
}
