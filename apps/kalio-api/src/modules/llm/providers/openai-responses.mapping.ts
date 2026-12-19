import type { LLMContent } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';
import type { LLMToolDef, StreamChatOptions } from '../llm.types';
import { reasoningItemsFor } from './openai-responses-reasoning.cache';

/** Models that must use /v1/responses on api.openai.com (chat/completions rejects function tools with reasoning). Extend here. */
const OPENAI_RESPONSES_MODEL_PATTERN = /^gpt-6/i;
const OPENAI_HOSTNAME = 'api.openai.com';

export function usesOpenAIResponsesApi(baseUrl: string, model: string): boolean {
  try {
    return new URL(baseUrl).hostname === OPENAI_HOSTNAME && OPENAI_RESPONSES_MODEL_PATTERN.test(model);
  } catch {
    return false;
  }
}

export type ResponsesInputItem = Record<string, unknown>;

function contentToText(content: LLMContent): string {
  if (typeof content === 'string') return content;
  return content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function userContent(content: LLMContent): string | Array<Record<string, unknown>> {
  if (typeof content === 'string') return content;
  return content.map((part) => (
    part.type === 'text'
      ? { type: 'input_text', text: part.text }
      : { type: 'input_image', image_url: part.image_url.url }
  ));
}

export function buildResponsesInput(messages: ContextManagedLLMMessage[]): ResponsesInputItem[] {
  const items: ResponsesInputItem[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      if (message.toolCallId) {
        items.push({ type: 'function_call_output', call_id: message.toolCallId, output: contentToText(message.content) });
      } else {
        items.push({ role: 'user', content: contentToText(message.content) });
      }
      continue;
    }
    if (message.role === 'assistant') {
      const firstCall = message.toolCalls?.[0];
      if (firstCall) items.push(...reasoningItemsFor(firstCall.id));
      const text = contentToText(message.content);
      if (text.length > 0) {
        items.push({ role: 'assistant', content: text });
      }
      for (const call of message.toolCalls ?? []) {
        items.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.args) });
      }
      continue;
    }
    items.push({
      role: message.role,
      content: message.role === 'user' ? userContent(message.content) : contentToText(message.content),
    });
  }
  return items;
}

export function buildResponsesTools(tools: LLMToolDef[]): Array<Record<string, unknown>> | undefined {
  if (tools.length === 0) return undefined;
  // Responses API defaults function tools to strict=true, which demands closed schemas; Kalio tool schemas are not.
  return tools.map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    strict: false,
  }));
}

export function buildResponsesRequestBody(
  model: string,
  messages: ContextManagedLLMMessage[],
  tools: LLMToolDef[],
  options: Pick<StreamChatOptions, 'maxOutputTokens' | 'structuredOutput'>,
): string {
  const { structuredOutput } = options;
  return JSON.stringify({
    model,
    input: buildResponsesInput(messages),
    stream: true,
    // Stateless: full input is sent every turn, so OpenAI must not retain conversations (API default is store: true).
    store: false,
    // Encrypted reasoning comes back with each response and is replayed with its function calls (T-49).
    include: ['reasoning.encrypted_content'],
    max_output_tokens: options.maxOutputTokens,
    tools: buildResponsesTools(tools),
    text: structuredOutput
      ? {
          format: {
            type: 'json_schema',
            name: structuredOutput.name,
            schema: structuredOutput.schema,
            strict: structuredOutput.strict,
            description: structuredOutput.description,
          },
        }
      : undefined,
  });
}

export function parseResponsesUsage(
  value: unknown,
): { promptTokens: number; completionTokens: number; totalTokens?: number; cachedPromptTokens?: number } | null {
  if (!value || typeof value !== 'object') return null;
  const usage = value as Record<string, unknown>;
  const input = typeof usage['input_tokens'] === 'number' ? usage['input_tokens'] : undefined;
  const output = typeof usage['output_tokens'] === 'number' ? usage['output_tokens'] : undefined;
  const total = typeof usage['total_tokens'] === 'number' ? usage['total_tokens'] : undefined;
  if (input === undefined && output === undefined && total === undefined) return null;
  const details = usage['input_tokens_details'];
  const cached = details && typeof details === 'object' ? (details as Record<string, unknown>)['cached_tokens'] : undefined;
  return {
    promptTokens: input ?? 0,
    completionTokens: output ?? Math.max((total ?? 0) - (input ?? 0), 0),
    totalTokens: total,
    ...(typeof cached === 'number' && cached > 0 ? { cachedPromptTokens: cached } : {}),
  };
}
